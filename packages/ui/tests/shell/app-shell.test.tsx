import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { AppShell, type FrameNotice } from '#ui/shell/index';

const Counter = () => {
  const [count, setCount] = useState(0);
  return (
    <button type="button" onClick={() => setCount(count + 1)}>
      Clicked {count}
    </button>
  );
};

const LOST: FrameNotice = { status: 'warning', message: 'Connection lost.' };

describe('AppShell', () => {
  test('the notice frames the sidebar too, not only the content panel', () => {
    render(
      <AppShell notice={LOST} sidebar={<nav aria-label="Sidebar nav" />}>
        <p>Home</p>
      </AppShell>,
    );
    const frame = screen.getByRole('status').parentElement;
    expect(frame).toContainElement(screen.getByRole('navigation', { name: 'Sidebar nav' }));
    expect(frame).toContainElement(screen.getByRole('main'));
  });

  test('a notice coming and going keeps the app mounted', () => {
    const { rerender } = render(
      <AppShell>
        <Counter />
      </AppShell>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clicked 0' }));

    rerender(
      <AppShell notice={LOST}>
        <Counter />
      </AppShell>,
    );
    expect(screen.getByRole('button', { name: 'Clicked 1' })).toBeInTheDocument();

    rerender(
      <AppShell>
        <Counter />
      </AppShell>,
    );
    expect(screen.getByRole('button', { name: 'Clicked 1' })).toBeInTheDocument();
  });

  test('the detail panel sits beside the main panel, not inside it', () => {
    render(
      <AppShell detail={<aside aria-label="Run PLAT-418" />}>
        <p>Home</p>
      </AppShell>,
    );
    const detail = screen.getByRole('complementary', { name: 'Run PLAT-418' });
    expect(screen.getByRole('main')).not.toContainElement(detail);
    expect(detail.previousElementSibling).toBe(screen.getByRole('main'));
  });

  test('marks the sidebar column folded or open so its width follows', () => {
    const { rerender } = render(
      <AppShell sidebar={<aside aria-label="Sidebar" />} collapsed>
        Page
      </AppShell>,
    );
    const column = screen.getByRole('complementary', { name: 'Sidebar' }).parentElement;
    expect(column).toHaveAttribute('data-collapsed', 'true');
    rerender(
      <AppShell sidebar={<aside aria-label="Sidebar" />} collapsed={false}>
        Page
      </AppShell>,
    );
    expect(column).toHaveAttribute('data-collapsed', 'false');
    expect(screen.getByRole('main')).toHaveTextContent('Page');
  });
});
