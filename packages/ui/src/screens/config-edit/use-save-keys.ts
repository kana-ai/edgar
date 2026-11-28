import { useEffect } from 'react';

export type SaveKeys = {
  readonly enabled: boolean;
  /** ⌘S in Settings, ⌘↵ in an editor where Enter types a new line. */
  readonly save: 's' | 'Enter';
  readonly onSave: () => void;
  readonly onCancel: () => void;
};

/** Esc cancels and ⌘S or ⌘↵ saves while a change is open; Esc inside a popup only closes it. */
export const useSaveKeys = ({ enabled, save, onSave, onCancel }: SaveKeys) => {
  useEffect(() => {
    if (!enabled) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === save.toLowerCase()) {
        event.preventDefault();
        onSave();
        return;
      }
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const inPopup =
        event.target instanceof Element &&
        event.target.closest(
          '[role="dialog"],[role="alertdialog"],[role="listbox"],[role="menu"]',
        ) !== null;
      if (!inPopup) onCancel();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [enabled, save, onSave, onCancel]);
};
