import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { CHAT_THREADS } from '#ui/screens/fixtures/index';
import type { ThreadRow } from '#ui/screens/chat/index';
import { ThreadList, type ThreadListProps } from '#ui/screens/chat/thread-list';

const rows = (day: string, count: number): readonly ThreadRow[] =>
  Array.from({ length: count }, (_unused, i) => ({
    ticket: `${day}-${i}`,
    run: `R-${day}-${i}`,
    state: 'running',
    title: `Thread ${day} ${i}`,
    line: 'Working',
    time: '09:00',
  }));

const threads: ThreadListProps['threads'] = {
  state: 'loaded',
  result: {
    ok: true,
    value: {
      ...CHAT_THREADS,
      days: [
        { label: 'Today', rows: rows('T', 20) },
        { label: 'Yesterday', rows: rows('Y', 10) },
      ],
    },
  },
};

const noop = () => undefined;

describe('ThreadList', () => {
  test('more threads than a page shows one page and a pager that moves to the next', () => {
    render(
      <ThreadList
        threads={threads}
        selected="workspace"
        query=""
        onQueryChange={noop}
        onOpen={noop}
        onRetry={noop}
      />,
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(20);
    expect(screen.getByText('1–20 of 30 threads')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(10);
    expect(screen.queryByRole('list', { name: 'Today' })).toBeNull();
    expect(
      within(screen.getByRole('list', { name: 'Yesterday' })).getAllByRole('listitem'),
    ).toHaveLength(10);
  });

  test('with no run thread yet there is no pager', () => {
    render(
      <ThreadList
        threads={{ state: 'loaded', result: { ok: true, value: { ...CHAT_THREADS, days: [] } } }}
        selected="workspace"
        query=""
        onQueryChange={noop}
        onOpen={noop}
        onRetry={noop}
      />,
    );
    expect(screen.getByText('Each run gets a thread when it starts.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
  });
});
