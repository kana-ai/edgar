import { describe, expect, test } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { type ConfirmationOutcome, ConfirmationDialog } from '#ui/surfaces/index';

const renderDialog = (onConfirm: () => ConfirmationOutcome | Promise<ConfirmationOutcome>) => {
  const changes: boolean[] = [];
  render(
    <ConfirmationDialog
      open
      onOpenChange={(open) => {
        changes.push(open);
      }}
      title="Stop this run?"
      description="PLAT-409 stops during Review, round 2."
      confirmLabel="Stop run"
      tone="danger"
      onConfirm={onConfirm}
    />,
  );
  return changes;
};

describe('ConfirmationDialog', () => {
  test('is an alert dialog named by its title', () => {
    renderDialog(() => ({ ok: true }));
    expect(screen.getByRole('alertdialog', { name: 'Stop this run?' })).toBeInTheDocument();
  });

  test('confirming calls back once and closes', async () => {
    let calls = 0;
    const changes = renderDialog(() => {
      calls += 1;
      return Promise.resolve({ ok: true });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop run' }));
    });
    expect(calls).toBe(1);
    expect(changes).toEqual([false]);
  });

  test('a refusal keeps the dialog open and says why', async () => {
    const changes = renderDialog(() =>
      Promise.resolve({ ok: false, message: 'The run already finished.' }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop run' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('The run already finished.');
    expect(changes).toEqual([]);
  });

  test('Cancel closes without confirming', () => {
    let calls = 0;
    const changes = renderDialog(() => {
      calls += 1;
      return { ok: true };
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(changes).toEqual([false]);
    expect(calls).toBe(0);
  });

  test('a confirm handler that throws leaves Cancel working', () => {
    const changes = renderDialog(() => {
      throw new Error('bug');
    });
    expect(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop run' }));
    }).toThrow('bug');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(changes).toEqual([false]);
  });

  test('while busy a second press does nothing and Cancel is blocked', () => {
    let calls = 0;
    const changes = renderDialog(() => {
      calls += 1;
      return new Promise<ConfirmationOutcome>(() => undefined);
    });
    const confirm = screen.getByRole('button', { name: 'Stop run' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(calls).toBe(1);
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(changes).toEqual([]);
  });
});
