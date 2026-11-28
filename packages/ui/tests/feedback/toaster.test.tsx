import { afterEach, describe, expect, jest, test } from 'bun:test';
import { act, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { createToastStore, Toaster } from '#ui/feedback/index';

const setup = () => {
  let now = 0;
  const store = createToastStore(() => now);
  render(<Toaster store={store} />);
  const pile = screen.getByRole('region', { name: 'Notifications (F8)' });
  return {
    store,
    pile,
    advance: (ms: number) => {
      now += ms;
    },
  };
};

const pill = (title: string): Element => {
  const element = screen.getByText(title).closest('li')?.firstElementChild;
  if (element === null || element === undefined) throw new Error(`no pill for ${title}`);
  return element;
};

const pointer = (
  make: typeof createEvent.pointerDown,
  element: Element,
  clientY: number,
  timeStamp: number,
) => {
  const event = make(element, { clientY, pointerId: 1 });
  /* React reads a zero timeStamp as missing, so tests start the clock above zero. */
  Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  fireEvent(element, event);
};

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  fireEvent(document, new Event('visibilitychange'));
};

afterEach(() => {
  jest.useRealTimers();
  setHidden(false);
});

describe('Toaster', () => {
  test('announces toasts politely, newest in front', () => {
    const { store, pile } = setup();
    act(() => {
      store.show({ title: 'First' });
      store.show({ title: 'Second' });
    });
    const list = screen.getByRole('list');
    expect(list).toHaveAttribute('aria-live', 'polite');
    expect(pile).toContainElement(list);
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Second',
      'First',
    ]);
  });

  test('F8 focuses the pile, which fans out, and Esc dismisses the front toast', () => {
    const { store } = setup();
    act(() => {
      store.show({ title: 'Back' });
      store.show({ title: 'Front' });
    });
    fireEvent.keyDown(document, { key: 'F8' });
    const target = screen.getByRole('list').parentElement;
    expect(document.activeElement).toBe(target);
    expect(target).toHaveAttribute('data-open', 'true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(store.getSnapshot().map((toast) => [toast.title, toast.leaving])).toEqual([
      ['Front', true],
      ['Back', false],
    ]);
  });

  test('pointing at the pile pauses the lifetime clock', () => {
    const { store, advance } = setup();
    act(() => {
      store.show({ title: 'Saved' });
    });
    const target = screen.getByRole('list').parentElement;
    if (target === null) throw new Error('pile target missing');
    fireEvent.pointerEnter(target);
    advance(10_000);
    expect(store.nextExpiry()).toBe(2400);
    fireEvent.pointerLeave(target);
    advance(400);
    expect(store.nextExpiry()).toBe(2000);
  });

  test('the action runs once and dismisses its toast', () => {
    const { store } = setup();
    let undone = 0;
    act(() => {
      store.show({
        title: 'Run stopped',
        action: {
          label: 'Undo',
          onAction: () => {
            undone += 1;
          },
        },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(undone).toBe(1);
    expect(store.getSnapshot()[0]?.leaving).toBe(true);
  });

  test('a toast leaves on its own when its lifetime runs out', () => {
    jest.useFakeTimers();
    const { store, advance } = setup();
    act(() => {
      store.show({ title: 'Saved' });
    });
    act(() => {
      advance(2399);
      jest.advanceTimersByTime(2399);
    });
    expect(store.getSnapshot()[0]?.leaving).toBe(false);
    act(() => {
      advance(1);
      jest.advanceTimersByTime(1);
    });
    expect(store.getSnapshot()[0]?.leaving).toBe(true);
  });

  test('Esc on the last toast gives focus back to where F8 took it from', () => {
    const { store, pile } = setup();
    const before = document.createElement('button');
    document.body.append(before);
    before.focus();
    act(() => {
      store.show({ title: 'Only' });
    });
    fireEvent.keyDown(document, { key: 'F8' });
    const target = screen.getByRole('list').parentElement;
    expect(document.activeElement).toBe(target);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(before);
    expect(pile.querySelector('[data-open]')).toBeNull();
    before.remove();
  });

  test('F8 does nothing while there are no toasts', () => {
    setup();
    const before = document.createElement('button');
    document.body.append(before);
    before.focus();
    fireEvent.keyDown(document, { key: 'F8' });
    expect(document.activeElement).toBe(before);
    before.remove();
  });

  test('focus leaving the pile closes it again', () => {
    const { store } = setup();
    act(() => {
      store.show({ title: 'Saved' });
    });
    fireEvent.keyDown(document, { key: 'F8' });
    const target = screen.getByRole('list').parentElement;
    if (target === null) throw new Error('pile target missing');
    expect(target).toHaveAttribute('data-open', 'true');
    fireEvent.blur(target, { relatedTarget: document.body });
    expect(target).not.toHaveAttribute('data-open');
  });

  test('a hidden tab pauses the lifetime clock', () => {
    const { store, advance } = setup();
    act(() => {
      store.show({ title: 'Saved' });
    });
    act(() => {
      setHidden(true);
    });
    advance(10_000);
    expect(store.nextExpiry()).toBe(2400);
    act(() => {
      setHidden(false);
    });
    advance(400);
    expect(store.nextExpiry()).toBe(2000);
  });

  test('a 44px swipe up dismisses, a slow short drag springs back', () => {
    const { store } = setup();
    act(() => {
      store.show({ id: 'far', title: 'Far' });
    });
    pointer(createEvent.pointerDown, pill('Far'), 100, 1000);
    pointer(createEvent.pointerMove, pill('Far'), 80, 1500);
    pointer(createEvent.pointerUp, pill('Far'), 80, 2000);
    expect(store.getSnapshot()[0]?.leaving).toBe(false);
    expect(pill('Far')).not.toHaveAttribute('data-dragging');
    pointer(createEvent.pointerDown, pill('Far'), 100, 3000);
    pointer(createEvent.pointerUp, pill('Far'), 56, 4000);
    expect(store.getSnapshot()[0]?.leaving).toBe(true);
    /* The exit animates from the release point instead of staying frozen mid-drag. */
    expect(pill('Far')).not.toHaveAttribute('data-dragging');
  });

  test('a quick flick dismisses even when short', () => {
    const { store } = setup();
    act(() => {
      store.show({ title: 'Flick' });
    });
    pointer(createEvent.pointerDown, pill('Flick'), 100, 1000);
    pointer(createEvent.pointerUp, pill('Flick'), 80, 1050);
    expect(store.getSnapshot()[0]?.leaving).toBe(true);
  });

  test('a failed toast is announced as an alert', () => {
    const { store } = setup();
    act(() => {
      store.show({ kind: 'failed', title: 'Linear didn’t answer' });
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Linear didn’t answer');
  });
});
