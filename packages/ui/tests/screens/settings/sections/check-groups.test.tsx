import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { CheckGroups, countLines, groupChecks } from '#ui/screens/settings/sections/check-groups';

describe('CheckGroups', () => {
  test('a check with many lines pages them with the same pager as every list', () => {
    const lines = Array.from({ length: 25 }, (_unused, index) => ({
      name: `project-${index + 1} has no [[checks]]`,
      state: 'wait' as const,
      group: 'projects',
    }));
    render(<CheckGroups checks={lines} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show 25, Projects' }));
    expect(screen.getByText('1–20 of 25 lines')).toBeInTheDocument();
    expect(screen.queryByText('project-21 has no [[checks]]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getByText('project-21 has no [[checks]]')).toBeInTheDocument();
  });
});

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
