import { describe, expect, test } from 'bun:test';
import type { Evidence } from '../../src/investigate/evidence';
import { unreadFindings } from '../../src/investigate/lines';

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

/**
 * Builds a window's evidence.
 * @param lines The kinds of line.
 * @returns The evidence, with one gap and no open incident.
 */
function evidence(lines: Evidence['lines']): Evidence {
  const window = { since: '2026-11-28T05:00:00.000Z', until: '2026-11-28T05:30:00.000Z' };
  return {
    input: { source: 'logs', tracker: 'cards', ...window },
    lines,
    gaps: ['logs: timeout'],
    open: [],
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
