import { describe, expect, test } from 'bun:test';
import {
  err,
  ok,
  problem,
  readBytes,
  untrusted,
  type LogPage,
  type LogQuery,
  type LogSource,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { errors } from '../../src/error';
import { readLogs } from '../../src/sessions/logs';

const signal = new AbortController().signal;
const now = Date.parse('2026-11-30T00:00:00Z');

/**
 * Builds a log source that answers every read the same, recording each query.
 * @param answer The answer.
 * @returns The source and the queries it got.
 */
function sourceOf(answer: Result<LogPage, ProviderError>) {
  const queries: LogQuery[] = [];
  const source: LogSource = {
    read: (query) => {
      queries.push(query);
      return Promise.resolve(answer);
    },
  };
  return { source, queries };
}

const page: LogPage = {
  entries: [
    {
      source: 'docker',
      service: 'api',
      timestamp: '2026-11-29T22:00:00.000Z',
      severity: 'warning',
      text: untrusted('slow query on acme'),
      labels: {},
    },
  ],
  cursor: null,
  gaps: [{ where: 'api', reason: 'line_limit' }],
  bytes: 30,
  complete: true,
};

describe('readLogs', () => {
  test("reads each source's last 24 hours from warnings up, one read within its byte cap, as one block", async () => {
    const { source, queries } = sourceOf(ok(page));
    const section = await readLogs(
      [{ source: 'docker', tracker: 'linear', logs: source }],
      now,
      signal,
    );
    expect(queries.map((query) => [query.since, query.until, query.minSeverity])).toEqual([
      ['2026-11-29T00:00:00.000Z', '2026-11-30T00:00:00.000Z', 'warning'],
    ]);
    expect(queries[0]?.maxBytes).toBeLessThanOrEqual(readBytes);
    expect(section.blocks.map((block) => block.label)).toEqual([
      'the log lines of docker from 2026-11-29T00:00:00.000Z to 2026-11-30T00:00:00.000Z',
    ]);
    const text = section.blocks[0]?.text ?? '';
    expect(text).toMatch(
      /^docker:2026-11-29T22:00:00\.000Z:[0-9a-f]{8} fingerprint [0-9a-f]{16} warning api seen 1 /,
    );
    expect(text).toContain('api: line_limit');
  });

  test('reads nothing and adds no block for a project with no log source', async () => {
    expect((await readLogs([], now, signal)).blocks).toEqual([]);
  });

  test('names a source whose read failed by its code, and still gives the others', async () => {
    const failure: ProviderError = {
      ...problem(errors, 'error_run_not_found', { run: 'x' }),
      retry: 'temporary',
      progress: 'sent_without_answer',
      provider: 'docker',
      operation: 'logs.read',
      vendorCode: undefined,
      target: undefined,
      cause: undefined,
    };
    const failed = sourceOf(err(failure));
    const read = sourceOf(ok(page));
    const section = await readLogs(
      [
        { source: 'docker', tracker: 'linear', logs: failed.source },
        { source: 'cloud', tracker: 'linear', logs: read.source },
      ],
      now,
      signal,
    );
    expect(section.blocks).toHaveLength(2);
    expect(section.blocks[0]?.text ?? '').toContain('error_run_not_found');
    expect(section.blocks[1]?.text ?? '').toContain('slow query on acme');
  });
});
