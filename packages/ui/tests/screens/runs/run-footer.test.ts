import { describe, expect, test } from 'bun:test';
import { shortcutsOf } from '#ui/screens/runs/run-footer';
import type { RunRow } from '#ui/screens/runs/runs-table';

const runIn = (state: RunRow['status']['state'], needs?: RunRow['needs']): RunRow => ({
  id: 'R-1',
  version: 1,
  started: '09:00',
  ticket: { label: 'T-1' },
  title: 'A run',
  stage: '1. Plan',
  status: { state },
  startedBy: 'Ada Park',
  needs,
});
const caps = (run: RunRow, canAct: boolean) => shortcutsOf(run, canAct).map((s) => s.label);

describe('shortcutsOf', () => {
  test('each state offers what the canvas shows, Open first and Copy link last', () => {
    expect(caps(runIn('waiting', 'question'), true)).toStrictEqual([
      'Open',
      'Answer',
      'Stop',
      'Logs',
      'Copy link',
    ]);
    expect(caps(runIn('waiting', 'approval'), true)).toStrictEqual([
      'Open',
      'Stop',
      'Logs',
      'Copy link',
    ]);
    expect(caps(runIn('running'), true)).toStrictEqual(['Open', 'Stop', 'Logs', 'Copy link']);
    expect(caps(runIn('claimed'), true)).toStrictEqual(['Open', 'Stop', 'Logs', 'Copy link']);
    expect(caps(runIn('failed'), true)).toStrictEqual(['Open', 'Retry', 'Logs', 'Copy link']);
    expect(caps(runIn('parked'), true)).toStrictEqual(['Open', 'Retry', 'Logs', 'Copy link']);
    expect(caps(runIn('succeeded'), true)).toStrictEqual(['Open', 'Logs', 'Copy link']);
    expect(caps(runIn('pending'), true)).toStrictEqual(['Open', 'Logs', 'Copy link']);
  });

  test('a viewer gets no Answer, Stop or Retry, since the server refuses them', () => {
    for (const state of ['waiting', 'running', 'failed'] as const) {
      expect(caps(runIn(state, 'question'), false)).toStrictEqual(['Open', 'Logs', 'Copy link']);
    }
  });
});
