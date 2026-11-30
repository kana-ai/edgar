import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen, within } from '@testing-library/react';
import {
  Changes,
  ChecksList,
  Metrics,
  PropertyList,
  RunHistory,
  RunList,
  type RunListItem,
  Transcript,
} from '#ui/data-display/index';

const present = (el: HTMLElement | undefined): HTMLElement => {
  if (el === undefined) throw new Error('element not rendered');
  return el;
};

const RUNS: readonly RunListItem[] = [
  {
    key: 'r1',
    state: 'waiting',
    ticket: 'PLAT-418',
    title: 'Move sessions to the new store',
    what: 'Answer a question',
    sub: 'asked 14 min ago',
    action: 'Answer',
    end: '',
  },
  {
    key: 'r2',
    state: 'running',
    ticket: 'PLAT-409',
    title: 'Add an audit log export',
    what: 'Review · stage 4 of 6',
    progress: 0.5,
    end: '21 min · $4.05',
  },
  {
    key: 'r3',
    state: 'succeeded',
    ticket: 'PLAT-401',
    title: 'Remove the old feature flags',
    what: 'Merged',
    whatState: 'succeeded',
    sub: 'PR #479',
    end: '12:40',
  },
];

describe('PropertyList and Metrics', () => {
  test('pair each label with its value', () => {
    render(<PropertyList items={[{ label: 'Took', value: '3m 30s' }]} />);
    expect(screen.getByText('Took').tagName).toBe('DT');
    expect(screen.getByText('3m 30s').tagName).toBe('DD');
  });

  test('a bad metric is coloured and keeps its muted suffix', () => {
    render(
      <Metrics
        items={[
          { label: 'Cost', value: '$4.05', suffix: 'of $12' },
          { label: 'Stage', value: '5 of 6 · failed', tone: 'bad' },
        ]}
      />,
    );
    expect(screen.getByText('5 of 6 · failed')).toHaveClass('text-bad');
    expect(screen.getByText('of $12')).toHaveClass('text-muted');
  });
});

describe('RunList', () => {
  test('shows what each run does, its note, its end, and a chip, bar or button only where given', () => {
    render(<RunList label="Home" items={RUNS} onSelect={() => undefined} />);
    const [first, second, third] = screen.getAllByRole('listitem').map((li) => within(li));
    const row = (found: typeof first) => {
      if (found === undefined) throw new Error('row not rendered');
      return found;
    };
    expect(row(first).getByText('Answer a question')).toBeInTheDocument();
    expect(row(first).getByText('asked 14 min ago')).toBeInTheDocument();
    expect(row(second).getByText('21 min · $4.05')).toBeInTheDocument();
    expect(
      [first, third]
        .map((found) =>
          row(found)
            .getByText(/^(Answer a question|Merged)$/)
            .closest('.rounded-chip'),
        )
        .map((chip) => chip !== null),
    ).toEqual([false, true]);
    expect(
      screen.getAllByRole('listitem').map((li) => li.querySelector('i')?.style.width ?? null),
    ).toEqual([null, '50%', null]);
    expect(screen.getAllByRole('button', { name: /^Answer/ }).length).toBe(1);
  });

  test('the action opens its own run, and names the run for screen readers', () => {
    const picked: string[] = [];
    render(
      <RunList
        label="Waiting on you"
        items={RUNS}
        onSelect={(key) => {
          picked.push(key);
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Answer Move sessions to the new store' }));
    expect(picked).toEqual(['r1']);
  });

  test('selects by key, marks the current row and rules between rows only', () => {
    const picked: string[] = [];
    render(
      <RunList
        label="Running"
        items={RUNS.slice(0, 2)}
        onSelect={(k) => {
          picked.push(k);
        }}
        selectedKey="r2"
      />,
    );
    fireEvent.click(screen.getByText('Move sessions to the new store'));
    expect(picked).toEqual(['r1']);
    expect(screen.getByRole('button', { name: 'Add an audit log export' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(screen.getAllByRole('listitem').map((li) => li.hasAttribute('data-ruled'))).toEqual([
      false,
      false,
    ]);
  });
});

describe('RunList ticket', () => {
  test('a linked ticket opens its tracker in a new tab, outside the row button, and the row still selects', () => {
    const picked: string[] = [];
    const [first] = RUNS;
    if (first === undefined) throw new Error('no run');
    const href = 'https://linear.app/acme/issue/PLAT-1';
    render(
      <RunList
        label="Running"
        items={[{ ...first, ticketHref: href }]}
        onSelect={(key) => {
          picked.push(key);
        }}
      />,
    );
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', href);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(link.closest('button')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: first.title }));
    expect(picked).toEqual([first.key]);
  });
});

describe('ChecksList', () => {
  test('failures come first with their output; passes show no output even when they have some', () => {
    render(
      <ChecksList
        failed={[
          { id: 'f', name: 'retries a failed job', durationSeconds: 11, error: 'Expected 3' },
        ]}
        passed={[
          { id: 'a', name: 'Type check', durationSeconds: 62, error: 'warning: unused import' },
          { id: 'b', name: 'Lint', durationSeconds: 18 },
        ]}
      />,
    );
    const [failedRegion, passedRegion] = screen.getAllByRole('region');
    const failed = present(failedRegion);
    const passed = present(passedRegion);
    expect(failed).toHaveAccessibleName('Failed');
    expect(passed).toHaveAccessibleName('Passed');
    const output = within(failed).getByLabelText('retries a failed job output');
    expect(within(output).getByText('Expected 3')).toHaveClass('font-mono');
    expect(output.parentElement).toHaveClass('text-bad');
    expect(within(failed).getByText('Failed', { selector: '.sr-only' })).toBeInTheDocument();
    expect(within(passed).getByText('1m 02s')).toBeInTheDocument();
    expect(within(passed).getByText('2')).toBeInTheDocument();
    expect(within(passed).getAllByText('Done', { selector: '.sr-only' })).toHaveLength(2);
    expect(within(passed).queryByText('warning: unused import')).toBeNull();
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(2);
  });

  test('titles its groups at the level the page asks for', () => {
    render(
      <ChecksList
        failed={[{ id: 'f', name: 'Lint', durationSeconds: 3 }]}
        passed={[{ id: 'p', name: 'Types', durationSeconds: 4 }]}
        heading="h2"
      />,
    );
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Failed1',
      'Passed1',
    ]);
  });
});

describe('Changes', () => {
  test('lists files with counts and shows the selected diff', () => {
    const picked: string[] = [];
    render(
      <Changes
        files={[
          { path: 'src/audit/export.ts', added: 118, removed: 12 },
          { path: 'docs/audit.md', added: 22, removed: 0 },
        ]}
        selectedKey="src/audit/export.ts"
        onSelect={(p) => {
          picked.push(p);
        }}
        lines={[
          { kind: 'remove', number: 13, text: 'const rows = await db.audit.findAll();' },
          { kind: 'add', number: 13, text: 'const stream = db.audit.stream();' },
        ]}
        note="Round 2 is still reviewing these changes"
      />,
    );
    const files = screen.getByRole('list', { name: 'Changed files' });
    expect(within(files).getAllByText('−12')).toHaveLength(1);
    fireEvent.click(within(files).getByText('docs/audit.md'));
    expect(picked).toEqual(['docs/audit.md']);
    expect(screen.getByText('const stream = db.audit.stream();').parentElement).toHaveAttribute(
      'data-kind',
      'add',
    );
    expect(screen.getByText('Round 2 is still reviewing these changes')).toBeInTheDocument();
    expect(within(files).getAllByRole('button')[0]).toHaveClass('bg-selected');
  });

  test('shows no diff when the selected path is not among the files', () => {
    render(
      <Changes
        files={[{ path: 'docs/audit.md', added: 22, removed: 0 }]}
        selectedKey="src/gone.ts"
        onSelect={() => undefined}
        lines={[{ kind: 'add', number: 1, text: 'stale line' }]}
        note="Round 2 is still reviewing these changes"
      />,
    );
    expect(screen.getByRole('list', { name: 'Changed files' })).toBeInTheDocument();
    expect(screen.queryByRole('figure')).toBeNull();
    expect(screen.queryByText('stale line')).toBeNull();
    expect(screen.queryByText('Round 2 is still reviewing these changes')).toBeNull();
  });
});

describe('Transcript and RunHistory', () => {
  test('a turn shows who, where, what and, with timestamps on, when', () => {
    render(
      <Transcript
        turns={[
          { id: 't', kind: 'tool', who: 'Run', stage: 'Fix', text: '14 passed', time: '09:38' },
        ]}
      />,
    );
    expect(screen.getByRole('button', { name: /Fix/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /Run/ })).toBeInTheDocument();
    expect(screen.getByText('09:38').tagName).toBe('TIME');
  });

  test('every run of a ticket shows its id, cost and second line', () => {
    render(
      <RunHistory
        runs={[
          {
            id: 'R-2483',
            state: 'failed',
            title: 'This run',
            costCents: 487,
            detail: 'Today 08:31',
          },
          {
            id: 'R-2451',
            state: 'cancelled',
            title: 'First run',
            costCents: 310,
            detail: 'Mon 10:12',
          },
        ]}
      />,
    );
    expect(screen.getByText('$4.87')).toBeInTheDocument();
    expect(screen.getByText('$3.10')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')[1]).toHaveClass('before:border-dashed');
    expect(screen.getAllByRole('listitem')[0]).not.toHaveClass('before:border-dashed');
  });
});
