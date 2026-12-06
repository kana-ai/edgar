import { describe, expect, test } from 'bun:test';
import { logCursor, ok, untrusted, type LogEntry } from '@edgar/core';
import { readWindow, type Evidence } from '../../src/investigate/evidence';
import { collectorPrint, unreadFindings } from '../../src/investigate/lines';

/** One kind of line a window holds. */
type Line = Evidence['lines'][number];

/**
 * Builds one kind of line.
 * @param index Tells the kinds apart.
 * @param change The facts that differ.
 * @returns The kind of line.
 */
function line(index: number, change: Partial<Line> = {}): Line {
  return {
    ref: `logs:2026-11-28T05:01:00.000Z:abcdef${String(index).padStart(2, '0')}`,
    fingerprint: String(index).padStart(16, '0'),
    service: 'api',
    severity: 'error',
    first: '2026-11-28T05:01:00.000Z',
    last: '2026-11-28T05:09:00.000Z',
    seen: 1,
    sample: 'error_example\nMore words.',
    ...change,
  };
}

const window = { since: '2026-11-28T05:00:00.000Z', until: '2026-11-28T05:30:00.000Z' };

/**
 * Builds a window's evidence.
 * @param lines The kinds of line.
 * @returns The evidence, with one gap and no open incident.
 */
function evidence(lines: Evidence['lines']): Evidence {
  return {
    input: { source: 'logs', tracker: 'cards', ...window },
    lines,
    gaps: ['logs: timeout'],
    open: [],
  };
}

/** The collector of the test source on the window's day. */
const collector = collectorPrint('logs', '2026-11-28');

/** The calls the failed runs name, so their messages differ in words, not only in numbers. */
const operations = ['issues.list', 'pulls.create', 'checks.read'];

/**
 * Builds the failure line of one run, as the failure source writes it: its code first, then a message that names one of three calls.
 * @param index Tells the runs apart.
 * @returns The line.
 */
function failed(index: number): LogEntry {
  return {
    source: 'edgar-self',
    service: 'card.to-pr/verify',
    timestamp: `2026-11-28T05:${String(index % 30).padStart(2, '0')}:00.000Z`,
    severity: 'error',
    text: untrusted(`error_github_unexpected\nGitHub refused ${operations[index % 3] ?? ''}.`),
    labels: { run: `run-${index}` },
  };
}

describe('unreadFindings', () => {
  test('names a finding by its service and its first line, and keeps the whole sample as evidence', () => {
    const [found] = unreadFindings(evidence([line(1, { seen: 4 })])).findings;
    expect(found).toMatchObject({ title: 'api: error_example', seen: 4, severity: 'error' });
    expect(found?.evidence.map((entry) => entry.sample)).toEqual(['error_example\nMore words.']);
  });

  test('files a critical line, and leaves a warning out', () => {
    const found = unreadFindings(
      evidence([line(1, { severity: 'warning' }), line(2, { severity: 'critical' })]),
    );
    expect(found.findings.map((finding) => finding.fingerprint)).toEqual([line(2).fingerprint]);
  });

  test('files the ten most seen kinds, and names the rest as a gap', () => {
    const kinds = Array.from({ length: 12 }, (_, index) => line(index, { seen: index + 1 }));
    const found = unreadFindings(evidence(kinds));
    expect(found.findings.map((finding) => finding.seen)).toEqual([
      12, 11, 10, 9, 8, 7, 6, 5, 4, 3,
    ]);
    expect(found.gaps).toEqual([
      'logs: timeout',
      'file_limit: 2 more kinds of error were not filed',
    ]);
  });

  test('keeps a title to 200 characters and names a line with no service', () => {
    const found = unreadFindings(evidence([line(1, { service: '', sample: 'x'.repeat(400) })]));
    const [finding] = found.findings;
    expect(finding?.title).toHaveLength(200);
    expect(finding?.service).toBe('unknown service');
  });

  test('files nothing for a quiet window', () => {
    expect(unreadFindings(evidence([]))).toMatchObject({ findings: [], gaps: ['logs: timeout'] });
  });
});

describe('unreadFindings on a source with a daily cap', () => {
  test('948 identical faults with different messages give one card, and an open card gets them as one occurrence', async () => {
    const entries = Array.from({ length: 948 }, (_, index) => failed(index));
    const page = { entries, cursor: logCursor.parse('c1'), gaps: [], bytes: 100, complete: true };
    const input = { source: 'edgar-self', tracker: 'cards', ...window };
    const read = await readWindow(
      { read: async () => ok(page) },
      input,
      new AbortController().signal,
    );
    if (!read.ok) throw new Error(read.error.code);
    const fresh = unreadFindings({ ...read.value, room: 10 });
    expect(fresh.findings.map((finding) => [finding.status, finding.seen])).toEqual([['new', 948]]);
    const [only] = fresh.findings;
    const open = [{ fingerprint: only?.fingerprint ?? '', title: 'GitHub', target: 'ENG-7' }];
    const again = unreadFindings({ ...read.value, open, room: 0 });
    expect(
      again.findings.map((finding) => [finding.status, finding.incident, finding.seen]),
    ).toEqual([['seen_again', 'ENG-7', 948]]);
  });

  test('files the first ten distinct faults of the day, and gathers the eleventh onto the collector', () => {
    const kinds = Array.from({ length: 11 }, (_, index) => line(index, { seen: 20 - index }));
    const found = unreadFindings({ ...evidence(kinds), room: 10 });
    expect(found.findings.map((finding) => finding.fingerprint)).toEqual([
      ...kinds.slice(0, 10).map((kind) => kind.fingerprint),
      collector,
    ]);
    expect(found.findings.at(-1)).toMatchObject({
      status: 'new',
      incident: null,
      title: 'logs is unhealthy: more faults than the daily cap on 2026-11-28',
      seen: 10,
    });
    expect(found.findings.at(-1)?.description).toContain('- api: error_example (seen 10 times)');
    expect(found.gaps).toEqual(['logs: timeout']);
  });

  test('gathers every new fault onto the open collector once the day is spent, and keeps each open incident as an occurrence', () => {
    const kinds = [line(1, { seen: 5 }), line(2, { seen: 4 }), line(3, { seen: 3 })];
    const open = [
      { fingerprint: line(1).fingerprint, title: 'Known', target: 'ENG-1' },
      { fingerprint: collector, title: 'Unhealthy', target: 'ENG-9' },
    ];
    const found = unreadFindings({ ...evidence(kinds), open, room: 0 });
    expect(
      found.findings.map((finding) => [finding.fingerprint, finding.status, finding.incident]),
    ).toEqual([
      [line(1).fingerprint, 'seen_again', 'ENG-1'],
      [collector, 'seen_again', 'ENG-9'],
    ]);
    expect(found.findings[1]?.seen).toBe(7);
  });

  test('names another collector on another day and for another source', () => {
    expect(
      new Set([
        collector,
        collectorPrint('logs', '2026-11-29'),
        collectorPrint('other', '2026-11-28'),
      ]).size,
    ).toBe(3);
  });
});
