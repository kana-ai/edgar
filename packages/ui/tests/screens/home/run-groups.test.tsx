import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import type { RunListItem } from '#ui/data-display/index';
import { RunGroups } from '#ui/screens/home/run-groups';

const ROW: RunListItem = {
  key: 'r1',
  state: 'running',
  ticket: 'PLAT-409',
  title: 'Add an audit log export',
  detail: 'Review, round 2',
  who: 'Ada Park',
  stage: { current: 4, total: 6 },
  costCents: 405,
  elapsedSeconds: 1260,
};

describe('RunGroups', () => {
  test('a group with more runs than its page counts with a plus and links to all of them', () => {
    let seen = 0;
    render(
      <RunGroups
        groups={[
          {
            id: 'running',
            label: 'Running',
            items: [ROW],
            startsOpen: true,
            onSeeAll: () => {
              seen += 1;
            },
          },
        ]}
        onSelect={() => undefined}
      />,
    );
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Running1+');
    fireEvent.click(screen.getByRole('button', { name: 'See all in Runs' }));
    expect(seen).toBe(1);
  });

  test('a group that shows every run counts them plainly and has no link', () => {
    render(
      <RunGroups
        groups={[{ id: 'running', label: 'Running', items: [ROW], startsOpen: true }]}
        onSelect={() => undefined}
      />,
    );
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Running1');
    expect(screen.queryByRole('button', { name: 'See all in Runs' })).toBeNull();
  });

  test('a folded group hides its link with its rows', () => {
    render(
      <RunGroups
        groups={[
          {
            id: 'queued',
            label: 'Queued',
            items: [ROW],
            startsOpen: false,
            onSeeAll: () => undefined,
          },
        ]}
        onSelect={() => undefined}
      />,
    );
    expect(screen.queryByRole('button', { name: 'See all in Runs' })).toBeNull();
  });
});
