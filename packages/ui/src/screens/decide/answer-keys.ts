import { type RefObject, useEffect } from 'react';

/** What the keys act on, read fresh on each key press. */
export type AnswerKeys = {
  /** How many answers the run offers; 1 to this many picks one. */
  readonly count: number;
  readonly answered: boolean;
  readonly pick: (index: number) => void;
  readonly send: () => void;
  readonly onLater: () => void;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
};

const typing = (target: EventTarget | null) =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && target.type !== 'radio');

/**
 * Tells which action a key press asks for, or nothing.
 * @param event The key press.
 * @param keys What the keys act on.
 * @returns The action to run, or undefined to let the key through.
 */
export const actionOf = (
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target'>,
  keys: AnswerKeys,
): (() => void) | undefined => {
  if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return undefined;
  const key = event.key.toLowerCase();
  const pick = Number.parseInt(key, 10);
  if (!keys.answered && pick >= 1 && pick <= keys.count) return () => keys.pick(pick - 1);
  if (key === 'enter' && !keys.answered && !(event.target instanceof HTMLButtonElement)) {
    return keys.send;
  }
  if (key === 'l' && !keys.answered) return keys.onLater;
  if (key === 'j') return keys.onNext;
  if (key === 'k') return keys.onPrevious;
  return undefined;
};

/**
 * Listens for the answer keys on the whole page: 1 to 3 pick, Enter sends, L later, J and K move on.
 * @param keys The latest values, refreshed after each render.
 * @returns Nothing.
 */
export const useAnswerKeys = (keys: RefObject<AnswerKeys>) => {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const action = actionOf(event, keys.current);
      if (action === undefined) return;
      event.preventDefault();
      action();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [keys]);
};
