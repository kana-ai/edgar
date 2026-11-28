import { describe, expect, mock, test } from 'bun:test';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { Home01Icon, PlayListIcon } from '#ui/icon/index';
import { type CommandGroup, type CommandItem, CommandMenu } from '#ui/navigation/index';

const GROUPS = [
  {
    label: 'Waiting on you',
    items: [
      { id: 'r-2481', label: 'Which staging database should the migration use?' },
      { id: 'r-2477', label: 'Approve pull request #1182', detail: 'Checks passed' },
    ],
  },
  {
    label: 'Go to',
    items: [
      { id: 'runs', label: 'Runs' },
      { id: 'usage', label: 'Usage' },
    ],
  },
] as const satisfies readonly CommandGroup[];

const Harness = ({ picked }: { picked: CommandItem[] }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <output aria-label="Menu state">{open ? 'open' : 'closed'}</output>
      <CommandMenu
        open={open}
        onOpenChange={setOpen}
        groups={GROUPS}
        onSelect={(item) => {
          picked.push(item);
        }}
      />
    </>
  );
};

const pressCommandK = () => {
  act(() => {
    fireEvent.keyDown(document, { key: 'k', metaKey: true });
  });
};

describe('CommandMenu', () => {
  test('⌘K opens it and Esc closes it', async () => {
    render(<Harness picked={[]} />);
    expect(screen.queryByRole('dialog')).toBeNull();

    pressCommandK();
    const input = await screen.findByRole('combobox', { name: 'Search' });
    expect(screen.getByRole('dialog', { name: 'Command menu' })).toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.getByLabelText('Menu state')).toHaveTextContent('closed');
  });

  test('arrow down then Enter picks the second row and closes', async () => {
    const picked: CommandItem[] = [];
    render(<Harness picked={picked} />);
    pressCommandK();
    const input = await screen.findByRole('combobox', { name: 'Search' });

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(picked.map((item) => item.id)).toEqual(['r-2477']);
    expect(screen.getByLabelText('Menu state')).toHaveTextContent('closed');
  });

  test('typing narrows the rows to matches', async () => {
    render(<Harness picked={[]} />);
    pressCommandK();
    const input = await screen.findByRole('combobox', { name: 'Search' });

    fireEvent.change(input, { target: { value: 'usage' } });

    await waitFor(() => {
      expect(screen.getAllByRole('option').map((row) => row.textContent)).toEqual(['Usage']);
    });
  });
});

const searchGroups: readonly CommandGroup[] = [
  {
    label: 'Runs',
    items: [
      {
        id: '/runs/run-1',
        label: 'Add the export button',
        detail: 'OCT-12',
        keywords: 'OCT-12 run-1',
        icon: PlayListIcon,
      },
    ],
  },
  { label: 'Go to', items: [{ id: '/', label: 'Home', icon: Home01Icon }] },
];

/**
 * Opens the menu with spies for each handler.
 * @returns The spies.
 */
function open() {
  const handlers = { onOpenChange: mock(), onSelect: mock(), onQueryChange: mock() };
  render(<CommandMenu open groups={searchGroups} {...handlers} />);
  return handlers;
}

describe('CommandMenu search', () => {
  test('typing a ticket finds the run by its keywords and Enter opens it', async () => {
    const handlers = open();
    const field = await screen.findByRole('combobox', { name: 'Search' });
    fireEvent.change(field, { target: { value: 'oct-12' } });
    expect(handlers.onQueryChange).toHaveBeenLastCalledWith('oct-12');
    await waitFor(() => {
      expect(screen.queryByRole('option', { name: /Home/ })).toBeNull();
    });
    expect(screen.getByRole('option', { name: /Add the export button/ })).toBeInTheDocument();
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(handlers.onSelect).toHaveBeenCalledTimes(1);
    expect(handlers.onSelect.mock.calls[0]?.[0]).toMatchObject({ id: '/runs/run-1' });
    expect(handlers.onOpenChange).toHaveBeenLastCalledWith(false);
  });

  test('a page is found by its name', async () => {
    const handlers = open();
    const field = await screen.findByRole('combobox', { name: 'Search' });
    fireEvent.change(field, { target: { value: 'home' } });
    await waitFor(() => {
      expect(screen.queryByRole('option', { name: /Add the export button/ })).toBeNull();
    });
    fireEvent.click(screen.getByRole('option', { name: /Home/ }));
    expect(handlers.onSelect.mock.calls[0]?.[0]).toMatchObject({ id: '/' });
  });
});
