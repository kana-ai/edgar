import { describe, expect, test } from 'bun:test';
import {
  err,
  fingerprint,
  ok,
  untrusted,
  type CallFailure,
  type LogEntry,
  type LogSource,
  type Result,
} from '@edgar/core';
import type { Workflow } from '@edgar/engine';
import type { OpenIncident, WindowFinding } from '../../src/investigate/evidence';
import type { WindowPorts } from '../../src/shared/ports';
import { windowAgents, windowFile, windowInvestigate } from '../../src/investigate/window';
import { drive, world, type World } from '../shared/world';

const input = {
  source: 'docker',
  tracker: 'linear',
  since: '2026-11-28T05:00:00.000Z',
  until: '2026-11-28T05:30:00.000Z',
};

/** The one line the source holds. */
const line: LogEntry = {
  source: 'docker',
  service: 'api',
  timestamp: '2026-11-28T05:01:00.000Z',
  severity: 'error',
  text: untrusted('timeout talking to db after 30s'),
  labels: {},
};

const source: LogSource = {
  read: async () =>
    ok({
      entries: [line],
      cursor: null,
      gaps: [],
      bytes: 100,
      complete: true,
    }),
};

/** What the window fakes saw. */
interface Seen {
  readonly filed: { readonly tracker: string; readonly finding: WindowFinding }[];
  readonly asked: string[];
  readonly counted: string[];
}

/**
 * Builds the workflow over fakes.
 * @param state The world, for stored inputs.
 * @param open The incidents the tracker has open.
 * @param filing What the tracker answers to each finding.
 * @param build Which window workflow to build.
 * @param logs The source the window reads, and how many cards it filed today.
 * @returns The workflow and what the fakes saw.
 */
function flow(
  state: World,
  open: readonly OpenIncident[] = [],
  filing: Result<undefined, CallFailure> = ok(undefined),
  build = windowInvestigate,
  logs: { readonly source: LogSource; readonly filed: number } = { source, filed: 0 },
): { workflow: Workflow; seen: Seen } {
  const seen: Seen = { filed: [], asked: [], counted: [] };
  const ports: WindowPorts = {
    stored: async (_context, step) => ok(state.stored.get(step)),
    logs: new Map([['docker', logs.source]]),
    incidents: async (_context, tracker): Promise<Result<readonly OpenIncident[], never>> => {
      seen.asked.push(tracker);
      return ok(open);
    },
    filedToday: async (_context, window): Promise<Result<number, never>> => {
      seen.counted.push(`${window.source} on ${window.until.slice(0, 10)}`);
      return ok(logs.filed);
    },
    file: async (_context, tracker, finding) => {
      seen.filed.push({ tracker, finding });
      return filing;
    },
  };
  const built = build(ports);
  if (!built.ok) throw new Error(built.error.message);
  return { workflow: built.value, seen };
}

/**
 * Sets the investigator's reply from the evidence it was shown: one finding on the first line.
 * @param state The world.
 */
function replyOnFirstLine(state: World): void {
  state.effects.investigate = [
    (current) => {
      const evidence = current.stored.get('investigate');
      const text = JSON.stringify(evidence);
      const ref = /"ref":"([^"]+)"/.exec(text)?.[1] ?? '';
      const fingerprint = /"fingerprint":"([0-9a-f]{16})"/.exec(text)?.[1] ?? '';
      current.replies.investigate = JSON.stringify({
        summary: 'Database timeouts.',
        findings: [
          {
            fingerprint,
            title: 'Database timeouts',
            description: 'The api times out talking to the database.',
            service: 'api',
            severity: 'error',
            evidence: [ref],
            seen: 1,
          },
        ],
        gaps: [],
      });
    },
  ];
}

describe('windowInvestigate', () => {
  test('reads the window, asks the investigator, and files each new finding on the tracker', async () => {
    const state = world();
    replyOnFirstLine(state);
    const { workflow, seen } = flow(state);
    const driven = await drive(workflow, state, input);
    expect(driven).toEqual({
      reached: ['evidence', 'investigate', 'investigated', 'filed'],
      failure: undefined,
      waiting: undefined,
    });
    expect(seen.asked).toEqual(['linear']);
    expect(
      seen.filed.map((entry) => [entry.tracker, entry.finding.status, entry.finding.seen]),
    ).toEqual([['linear', 'new', 1]]);
    expect(state.prompts[0]).toContain('timeout talking to db after 30s');
  });

  test('files a finding of an open incident as that incident seen again', async () => {
    const state = world();
    replyOnFirstLine(state);
    const line = await source.read({ limit: 1, maxBytes: 1, signal: new AbortController().signal });
    const first = line.ok ? line.value.entries[0] : undefined;
    const print = first === undefined ? '' : fingerprint(first);
    const { workflow, seen } = flow(state, [
      { fingerprint: print, title: 'Timeouts', target: 'ENG-7' },
    ]);
    await drive(workflow, state, input);
    expect(seen.filed.map((entry) => [entry.finding.status, entry.finding.incident])).toEqual([
      ['seen_again', 'ENG-7'],
    ]);
    expect(state.prompts[0]).toContain(`${print}: Timeouts`);
  });

  test('stops when the source names no mounted log source, before any agent runs', async () => {
    const state = world();
    const { workflow } = flow(state);
    const driven = await drive(workflow, state, { ...input, source: 'gone' });
    expect(driven).toMatchObject({
      reached: ['evidence'],
      failure: { code: 'error_window_source_unknown', retry: 'permanent' },
    });
  });

  test('fails at filed with the code of a tracker that cannot take a finding', async () => {
    const state = world();
    replyOnFirstLine(state);
    const refused: Result<undefined, CallFailure> = err({
      code: 'error_window_filing_unsupported',
      kind: 'invalid',
      message: 'The tracker cannot open a card.',
      fix: 'Use another tracker.',
      retry: 'permanent',
      progress: 'not_sent',
    });
    const { workflow } = flow(state, [], refused);
    const driven = await drive(workflow, state, input);
    expect(driven).toMatchObject({
      reached: ['evidence', 'investigate', 'investigated', 'filed'],
      failure: { code: 'error_window_filing_unsupported', retry: 'permanent' },
    });
  });

  test('names the investigator', () => {
    expect(windowAgents).toEqual({ investigate: 'investigator' });
  });
});

describe('windowFile', () => {
  test('files each kind of error with no agent, which no session opens for', async () => {
    const state = world();
    const { workflow, seen } = flow(state, [], ok(undefined), windowFile);
    const driven = await drive(workflow, state, input);
    expect(driven).toEqual({
      reached: ['evidence', 'filed'],
      failure: undefined,
      waiting: undefined,
    });
    expect(state.prompts).toEqual([]);
    expect(seen.filed).toMatchObject([
      {
        tracker: 'linear',
        finding: {
          status: 'new',
          incident: null,
          title: 'api: timeout talking to db after 30s',
          severity: 'error',
          seen: 1,
        },
      },
    ]);
  });

  test('files a kind whose incident is open as that incident seen again', async () => {
    const open = [{ fingerprint: fingerprint(line), title: 'Timeouts', target: 'card-7' }];
    const state = world();
    const { workflow, seen } = flow(state, open, ok(undefined), windowFile);
    await drive(workflow, state, input);
    expect(seen.filed.map((entry) => [entry.finding.status, entry.finding.incident])).toEqual([
      ['seen_again', 'card-7'],
    ]);
  });
});

describe('windowFile on a source with a daily cap', () => {
  const capped: LogSource = {
    read: async () =>
      ok({
        entries: [line, { ...line, service: 'worker' }],
        cursor: null,
        gaps: [],
        bytes: 100,
        complete: true,
      }),
    filing: { dailyCap: 10 },
  };

  test('files the new fault the day has room for, and gathers the next onto the collector', async () => {
    const state = world();
    const logs = { source: capped, filed: 9 };
    const { workflow, seen } = flow(state, [], ok(undefined), windowFile, logs);
    await drive(workflow, state, input);
    expect(seen.counted).toEqual(['docker on 2026-11-28']);
    expect(seen.filed.map((entry) => [entry.finding.status, entry.finding.title])).toEqual([
      ['new', 'api: timeout talking to db after 30s'],
      ['new', 'docker is unhealthy: more faults than the daily cap on 2026-11-28'],
    ]);
  });

  test('never counts the day of a source that sets no cap', async () => {
    const state = world();
    const { workflow, seen } = flow(state, [], ok(undefined), windowFile);
    await drive(workflow, state, input);
    expect(seen.counted).toEqual([]);
  });
});
