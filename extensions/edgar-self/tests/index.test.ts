import { describe, expect, test } from 'bun:test';
import {
  fingerprint,
  logCursor,
  ok,
  untrusted,
  type LogEntry,
  type LogSource,
  type MountContext,
} from '@edgar/core';
import { edgarSelf } from '../src/index';

const signal = new AbortController().signal;

/**
 * Builds the log line of one failed run, as the host's failure source writes it.
 * @param step The workflow and step.
 * @param code The error code.
 * @param ago How many minutes ago it ended.
 * @returns The log line.
 */
function failure(step: string, code: string, ago: number): LogEntry {
  return {
    source: 'edgar-self',
    service: step,
    timestamp: new Date(Date.now() - ago * 60_000).toISOString(),
    severity: 'error',
    text: untrusted(`${code}\nGitHub answered issues.list with status 418, run ${ago}.`),
    labels: { run: `run-${ago}` },
  };
}

/**
 * Builds the host context with a failure source that answers one page.
 * @param entries The failed runs, as log lines.
 * @returns The context, and the mount ids the source was asked for.
 */
function hostWith(entries: readonly LogEntry[]) {
  const asked: string[] = [];
  const source: LogSource = {
    read: async () =>
      ok({ entries, cursor: logCursor.parse('c1'), gaps: [], bytes: 100, complete: true }),
  };
  const context: MountContext = {
    environment: {},
    fetch: async () => new Response(null),
    failures: (mountId) => {
      asked.push(mountId);
      return source;
    },
  };
  return { context, asked };
}

describe('edgarSelf', () => {
  test('groups failures by step and code into counted incidents written by the mount', async () => {
    const { context, asked } = hostWith([
      failure('card.to-pr/verify', 'error_github_unexpected', 3),
      failure('card.to-pr/verify', 'error_github_unexpected', 2),
      failure('card.to-pr/open', 'error_github_unexpected', 1),
    ]);
    const built = edgarSelf({}, { id: 'self' }).feeder?.(context);
    if (built?.ok !== true) throw new Error('the feeder was not built');
    expect(built.value.machine).toBe(true);
    const page = await built.value.poll(null, signal);
    if (!page.ok) throw new Error(page.error.code);
    expect(asked).toEqual(['self']);
    expect(page.value.items.map((item) => [String(item.title), item.state])).toEqual([
      ['EDGAR · card.to-pr/verify: error_github_unexpected', 'open'],
      ['EDGAR · card.to-pr/open: error_github_unexpected', 'open'],
    ]);
    expect(page.value.items[0]?.body).toContain('Seen 2 times');
    expect(page.value.items[0]?.author.id).toBe('logs:self');
  });

  test('closes an incident once no new occurrence came for its window', async () => {
    const { context } = hostWith([failure('card.to-pr/verify', 'error_github_unexpected', 90)]);
    const built = edgarSelf().feeder?.(context);
    if (built?.ok !== true) throw new Error('the feeder was not built');
    const page = await built.value.poll(null, signal);
    expect(page.ok && page.value.items.map((item) => item.state)).toEqual(['open', 'closed']);
  });

  test('files nothing for a fault the register of known decisions names, by its code or its fingerprint', async () => {
    const known = failure('card.to-pr/open', 'error_github_unexpected', 2);
    const named = failure('card.to-pr/verify', 'error_known_quirk', 3);
    const kept = failure('card.to-pr/verify', 'error_github_unexpected', 1);
    const { context } = hostWith([known, named, kept]);
    const options = { knownDecisions: ['error_known_quirk', fingerprint(known)] };
    const built = edgarSelf(options).logs?.(context);
    if (built?.ok !== true) throw new Error('the logs source was not built');
    const read = await built.value.read({ limit: 10, maxBytes: 1024, signal });
    expect(read.ok && read.value.entries).toEqual([kept]);
    const feeder = edgarSelf(options).feeder?.(context);
    if (feeder?.ok !== true) throw new Error('the feeder was not built');
    const page = await feeder.value.poll(null, signal);
    expect(page.ok && page.value.items.map((item) => String(item.title))).toEqual([
      'EDGAR · card.to-pr/verify: error_github_unexpected',
    ]);
  });

  test('leaves out a fault whose incident has a filed ticket the register names by its key, and keeps one whose tickets it does not name', async () => {
    const named = {
      ...failure('card.to-pr/open', 'error_known_quirk', 2),
      labels: { run: 'run-2', cards: 'ENG-7 ENG-12' },
    };
    const other = {
      ...failure('card.to-pr/verify', 'error_github_unexpected', 1),
      labels: { run: 'run-1', cards: 'ENG-9' },
    };
    const { context } = hostWith([named, other]);
    const built = edgarSelf({ knownDecisions: ['ENG-12'] }).logs?.(context);
    if (built?.ok !== true) throw new Error('the logs source was not built');
    const read = await built.value.read({ limit: 10, maxBytes: 1024, signal });
    expect(read.ok && read.value.entries).toEqual([other]);
  });

  test('says its tickets go to the team, assignee and label of its options, ten a day by default', () => {
    const { context } = hostWith([]);
    const plain = edgarSelf().logs?.(context);
    const routed = edgarSelf({
      dailyCap: 3,
      team: 'OPS',
      assignee: 'dana@acme.example',
      label: 'edgar-fault',
    }).logs?.(context);
    expect(plain?.ok === true && plain.value.filing).toEqual({ dailyCap: 10 });
    expect(routed?.ok === true && routed.value.filing).toEqual({
      dailyCap: 3,
      team: 'OPS',
      assignee: 'dana@acme.example',
      label: 'edgar-fault',
    });
  });

  test('takes a daily cap up to 1000, and refuses more or none', () => {
    const cap = (dailyCap: number) => edgarSelf.definition.options.safeParse({ dailyCap }).success;
    expect([cap(300), cap(1000), cap(1001), cap(0)]).toEqual([true, true, false, false]);
  });

  test('reads nothing and says why when the host gives it no failures', async () => {
    const built = edgarSelf().logs?.({ environment: {}, fetch: async () => new Response(null) });
    if (built?.ok !== true) throw new Error('the logs source was not built');
    const read = await built.value.read({ limit: 1, maxBytes: 1, signal });
    expect(read).toMatchObject({
      ok: false,
      error: { code: 'error_extension_failures_unavailable' },
    });
  });
});
