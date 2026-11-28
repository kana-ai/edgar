import { describe, expect, test } from 'bun:test';
import { countLines, groupChecks } from '#ui/screens/settings/sections/check-groups';

describe('groupChecks', () => {
  test('gives one group per check, in first-seen order, under its worst state', () => {
    const groups = groupChecks([
      { name: 'acme, 2 projects', state: 'ok', group: 'workspace' },
      { name: 'EDGAR_PORT set', state: 'ok', group: 'environment' },
      { name: 'web has no [[checks]]', state: 'wait', group: 'projects' },
      { name: 'EDGAR_URL not set', state: 'skip', group: 'environment' },
      { name: 'api has no [[checks]]', state: 'bad', group: 'projects' },
    ]);
    expect(groups.map((group) => [group.label, group.state, group.lines.length])).toEqual([
      ['Workspace', 'ok', 1],
      ['Environment', 'ok', 2],
      ['Projects', 'bad', 2],
    ]);
  });

  test('falls back to the line itself when it names no group', () => {
    expect(groupChecks([{ name: 'loaded', state: 'skip' }]).map((group) => group.label)).toEqual([
      'Loaded',
    ]);
  });
});

describe('countLines', () => {
  test('counts by state, worst first, and leaves out a state with none', () => {
    expect(
      countLines([
        { name: 'a', state: 'ok' },
        { name: 'b', state: 'skip' },
        { name: 'c', state: 'wait' },
        { name: 'd', state: 'wait' },
      ]),
    ).toBe('2 to look at · 1 passed · 1 skipped');
  });
});
