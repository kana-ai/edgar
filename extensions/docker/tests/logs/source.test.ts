import { describe, expect, test } from 'bun:test';
import { logCursor, type LogQuery } from '@edgar/core';
import { dockerSource } from '../../src/logs/source';
import { engine, fixture, frame, multiplexed } from '../fixtures/engine';

const socket = '/run/edgar/docker.sock';
const signal = new AbortController().signal;
const api = '9cd87474be90';
const other = '8dfafdbc3a40';

/**
 * Builds a query with room to spare.
 * @param extra Fields to override.
 * @returns The query.
 */
function query(extra: Partial<LogQuery> = {}): LogQuery {
  return { limit: 100, maxBytes: 1_000_000, signal, ...extra };
}

/**
 * Builds a logs answer of timestamped lines.
 * @param lines The stream and text of each line.
 * @returns The response.
 */
function logs(lines: readonly (readonly [1 | 2, string])[]): Response {
  return multiplexed(lines.map(([stream, text]) => frame(stream, `${text}\n`)));
}

describe('dockerSource', () => {
  test('reads the newest lines of each container on a first read, with severity and service', async () => {
    const fake = engine({
      '/containers/json': [await fixture('containers')],
      [`/containers/${other}/logs`]: [logs([[1, '2026-11-28T05:00:00.5Z started']])],
      [`/containers/${api}/logs`]: [
        logs([
          [2, '2026-11-28T05:00:01.123456789Z ERROR: payment failed'],
          [1, '2026-11-28T05:00:02Z GET /health 200'],
        ]),
      ],
    });
    const result = await dockerSource({ socket }, fake.fetch).read(query());
    expect(fake.paths.slice(1)).toEqual([
      `/containers/${other}/logs?stdout=1&stderr=1&timestamps=1&tail=50`,
      `/containers/${api}/logs?stdout=1&stderr=1&timestamps=1&tail=50`,
    ]);
    if (!result.ok) throw new Error(result.error.code);
    expect(
      result.value.entries.map((entry) => [
        entry.service,
        entry.timestamp,
        entry.severity,
        entry.text,
      ]),
    ).toEqual([
      ['boring_feynman', '2026-11-28T05:00:00.500Z', 'info', 'started'],
      ['api', '2026-11-28T05:00:01.123Z', 'error', 'ERROR: payment failed'],
      ['api', '2026-11-28T05:00:02.000Z', 'info', 'GET /health 200'],
    ]);
    expect(result.value.complete).toBe(true);
    expect(result.value.cursor).toBe(
      logCursor.parse(`${other}=1795842000.500000000,${api}=1795842002.000000000`),
    );
  });

  test('gives each line the commit of its image when the image names a full one, and no environment', async () => {
    const fake = engine({
      '/containers/json': [await fixture('containers')],
      [`/containers/${other}/logs`]: [logs([[1, '2026-11-28T05:00:00.5Z started']])],
      [`/containers/${api}/logs`]: [logs([[2, '2026-11-28T05:00:01Z ERROR: payment failed']])],
    });
    const result = await dockerSource({ socket }, fake.fetch).read(query());
    if (!result.ok) throw new Error(result.error.code);
    expect(
      result.value.entries.map((entry) => [entry.service, entry.commit, entry.environment]),
    ).toEqual([
      ['boring_feynman', undefined, undefined],
      ['api', '3f2a9c1e5b7d4086a1c2e3f4b5a69788796a5b4c', undefined],
    ]);
  });

  test('resumes after the saved stamp, skipping lines it already read', async () => {
    const fake = engine({
      '/containers/json': [await fixture('containers')],
      [`/containers/${other}/logs`]: [logs([])],
      [`/containers/${api}/logs`]: [
        logs([
          [1, '2026-11-28T05:00:02Z old line'],
          [1, '2026-11-28T05:00:03.25Z new line'],
        ]),
      ],
    });
    const cursor = logCursor.parse(`${api}=1795842002.000000000`);
    const result = await dockerSource({ socket }, fake.fetch).read(query({ cursor }));
    expect(fake.paths[2]).toBe(
      `/containers/${api}/logs?stdout=1&stderr=1&timestamps=1&since=1795842002.000000000`,
    );
    expect(result.ok && result.value.entries.map((entry) => String(entry.text))).toEqual([
      'new line',
    ]);
    expect(result.ok && result.value.cursor).toBe(logCursor.parse(`${api}=1795842003.250000000`));
  });

  test('keeps lines at the severity floor and the filter, while the cursor passes every line', async () => {
    const fake = engine({
      '/containers/json': [await fixture('containers')],
      [`/containers/${other}/logs`]: [logs([])],
      [`/containers/${api}/logs`]: [
        logs([
          [2, '2026-11-28T05:00:01Z ERROR: payment failed'],
          [2, '2026-11-28T05:00:02Z ERROR: login failed'],
          [1, '2026-11-28T05:00:03Z served'],
        ]),
      ],
    });
    const result = await dockerSource({ socket }, fake.fetch).read(
      query({ minSeverity: 'error', filter: 'PAYMENT' }),
    );
    expect(result.ok && result.value.entries.map((entry) => String(entry.text))).toEqual([
      'ERROR: payment failed',
    ]);
    expect(result.ok && result.value.cursor).toBe(logCursor.parse(`${api}=1795842003.000000000`));
  });

  test('stops at the line bound and says it is not caught up', async () => {
    const fake = engine({
      '/containers/json': [await fixture('containers')],
      [`/containers/${other}/logs`]: [logs([[1, '2026-11-28T05:00:00Z a']])],
      [`/containers/${api}/logs`]: [
        logs([
          [1, '2026-11-28T05:00:01Z b'],
          [1, '2026-11-28T05:00:02Z c'],
        ]),
      ],
    });
    const cursor = logCursor.parse(`${api}=1795841000.000000000,${other}=1795841000.000000000`);
    const result = await dockerSource({ socket }, fake.fetch).read(query({ limit: 2, cursor }));
    expect(result.ok && result.value.entries.map((entry) => String(entry.text))).toEqual([
      'a',
      'b',
    ]);
    expect(result.ok && result.value.complete).toBe(false);
  });

  test('splits the byte budget over containers and leaves a cut line for the next read', async () => {
    const body = new Uint8Array([
      ...frame(1, '2026-11-28T05:00:01Z first\n'),
      ...frame(1, `2026-11-28T05:00:02Z ${'x'.repeat(200)}\n`),
    ]);
    const fake = engine({
      '/containers/json': [await fixture('containers')],
      [`/containers/${other}/logs`]: [logs([])],
      [`/containers/${api}/logs`]: [multiplexed([body])],
    });
    const result = await dockerSource({ socket }, fake.fetch).read(query({ maxBytes: 200 }));
    expect(result.ok && result.value.entries.map((entry) => String(entry.text))).toEqual(['first']);
    expect(result.ok && result.value.complete).toBe(false);
    expect(result.ok && result.value.bytes).toBeLessThanOrEqual(200);
  });

  test('reports a container that went away and lines without a timestamp as gaps', async () => {
    const fake = engine({
      '/containers/json': [await fixture('containers')],
      [`/containers/${other}/logs`]: [
        Response.json({ message: 'No such container' }, { status: 404 }),
      ],
      [`/containers/${api}/logs`]: [logs([[1, 'no timestamp here']])],
    });
    const result = await dockerSource({ socket }, fake.fetch).read(query());
    expect(result.ok && result.value.gaps).toEqual([
      { where: 'container boring_feynman', reason: 'gone' },
      { where: 'container shop-api-1', reason: 'unreadable' },
    ]);
  });

  test('reports containers past the limit as a gap', async () => {
    const many = Array.from({ length: 22 }, (_unused, index) => ({
      Id: index.toString(16).padStart(12, '0'),
      Names: [`/c${String(index).padStart(2, '0')}`],
    }));
    const routes = Object.fromEntries(
      many.map((container) => [`/containers/${container.Id}/logs`, [logs([])]]),
    );
    const fake = engine({ '/containers/json': [Response.json(many)], ...routes });
    const result = await dockerSource({ socket }, fake.fetch).read(query());
    expect(result.ok && result.value.gaps).toEqual([
      { where: '2 more containers', reason: 'source_limit' },
    ]);
    expect(fake.paths).toHaveLength(21);
  });

  test('refuses a cursor it did not write without calling Docker', async () => {
    const fake = engine({});
    const result = await dockerSource({ socket }, fake.fetch).read(
      query({ cursor: logCursor.parse('nope') }),
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_docker_cursor_invalid', progress: 'not_sent' },
    });
    expect(fake.paths).toHaveLength(0);
  });

  test('passes a server error on a logs call through as temporary', async () => {
    const fake = engine({
      '/containers/json': [await fixture('containers')],
      [`/containers/${other}/logs`]: [Response.json({ message: 'boom' }, { status: 500 })],
    });
    const result = await dockerSource({ socket }, fake.fetch).read(query());
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_docker_unavailable', retry: 'temporary', target: 'boring_feynman' },
    });
  });

  test('passes a time range as since and until', async () => {
    const fake = engine({
      '/containers/json': [Response.json([{ Id: api, Names: ['/api'] }])],
      '/containers/': [logs([])],
    });
    await dockerSource({ socket }, fake.fetch).read(
      query({ since: '2026-11-28T05:00:00.250Z', until: '2026-11-28T06:00:00Z' }),
    );
    expect(fake.paths[1]).toBe(
      `/containers/${api}/logs?stdout=1&stderr=1&timestamps=1&since=1795842000.250000000&until=1795845600.000000000`,
    );
  });
});
