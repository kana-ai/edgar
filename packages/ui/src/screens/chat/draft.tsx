import { type KeyboardEvent, type RefObject, useMemo, useRef, useState } from 'react';
import { TextArea } from '#ui/field/index';
import { cn } from '#ui/styling/index';
import {
  type DraftPart,
  draftParts,
  insertMention,
  matchMentions,
  mentionBefore,
  mentionQuery,
} from './text';
import type { Mention } from './types';

const TEXT = 'font-sans text-toast leading-5 tracking-normal break-words whitespace-pre-wrap';

const PART_LOOK = {
  plain: undefined,
  mention:
    'rounded-[4px] bg-run-soft text-run shadow-[0_0_0_2px_var(--edgar-run-soft)] [box-decoration-break:clone]',
  draft: 'text-run',
  name: 'text-run',
} as const satisfies Record<DraftPart['kind'], string | undefined>;

export type DraftFieldProps = {
  field: RefObject<HTMLTextAreaElement | null>;
  value: string;
  placeholder: string;
  disabled: boolean;
  /** The ids the # menu offers; a #mention of one is drawn as a token. */
  ids: ReadonlySet<string>;
  onChange: (value: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
};

/**
 * The composer's text: a plain textarea, so typing, IME and undo stay the browser's own, over a mirror that draws the same text with #mentions and run names coloured. The textarea's letters are transparent; its caret, selection and placeholder show.
 * @param props The draft, the known ids and the handlers.
 * @returns The field.
 */
export const DraftField = ({
  field,
  value,
  placeholder,
  disabled,
  ids,
  onChange,
  onKeyDown,
}: DraftFieldProps) => {
  const mirror = useRef<HTMLDivElement>(null);
  return (
    <div className="relative">
      <div
        ref={mirror}
        aria-hidden="true"
        data-draft-mirror=""
        className={cn(TEXT, 'pointer-events-none absolute inset-0 overflow-hidden text-ink')}
      >
        {draftParts(value, ids).map((part) => (
          <span key={part.start} className={PART_LOOK[part.kind]}>
            {part.text}
          </span>
        ))}{' '}
      </div>
      <TextArea
        ref={field}
        rows={2}
        aria-label="Message"
        placeholder={placeholder}
        disabled={disabled}
        value={value}
        onValueChange={(next: string) => {
          onChange(next);
        }}
        onKeyDown={onKeyDown}
        onScroll={(event) => {
          if (mirror.current !== null) mirror.current.scrollTop = event.currentTarget.scrollTop;
        }}
        className={cn(
          TEXT,
          'relative min-h-10 resize-none rounded-none bg-transparent p-0 text-transparent caret-ink inset-ring-0 [scrollbar-width:none] placeholder:text-muted focus:inset-ring-0 focus:ring-0 data-[disabled]:opacity-100 [&::-webkit-scrollbar]:hidden',
        )}
      />
    </div>
  );
};

/**
 * Holds one composer's draft, the # menu's state and what the keys do: ⌘↵ sends, the open menu takes the arrows, Enter and Escape, and Backspace right after a #mention removes it whole.
 * @param options The first draft, the menu's runs, whether sending is blocked, and the send.
 * @returns The draft and its field, the known ids, the menu's rows and highlight, and the handlers.
 */
export const useDraft = ({
  initialDraft,
  mentions,
  blocked,
  onSend,
}: {
  initialDraft: string;
  mentions: readonly Mention[];
  blocked: boolean;
  onSend: (text: string) => void;
}) => {
  const [draft, setDraft] = useState(initialDraft);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const ids = useMemo(() => new Set(mentions.map((mention) => mention.id)), [mentions]);
  const query = mentionQuery(draft);
  const items = query === undefined || dismissed ? [] : matchMentions(mentions, query);
  const at = Math.min(active, items.length - 1);
  const current = items[at];
  const change = (next: string) => {
    setDraft(next);
    setActive(0);
    setDismissed(false);
  };
  const send = () => {
    if (draft.trim() === '' || blocked) return;
    onSend((current === undefined ? draft : insertMention(draft, current.id)).trim());
    change('');
  };
  const pick = (id: string) => {
    change(insertMention(draft, id));
    field.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Backspace') selectMention(field.current, draft, ids, event);
    else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      send();
    } else if (current !== undefined) {
      const menu = { at, count: items.length, id: current.id, setActive, pick, setDismissed };
      if (menuKey(event.key, menu)) event.preventDefault();
    }
  };
  const mention = () => {
    change(`${draft}${draft === '' || draft.endsWith(' ') ? '' : ' '}#`);
    field.current?.focus();
  };
  return { draft, field, ids, items, at, change, send, pick, mention, onKeyDown };
};

/**
 * Handles a key the open # menu takes: the arrows move the highlight, wrapping at either end, Enter inserts it and Escape closes the menu.
 * @param key The key pressed.
 * @param menu The highlighted row, how many rows there are, the highlighted id and what each key does.
 * @returns Whether the menu took the key.
 */
const menuKey = (
  key: string,
  menu: {
    readonly at: number;
    readonly count: number;
    readonly id: string;
    readonly setActive: (at: number) => void;
    readonly pick: (id: string) => void;
    readonly setDismissed: (dismissed: boolean) => void;
  },
): boolean => {
  if (key === 'ArrowDown' || key === 'ArrowUp')
    menu.setActive((menu.at + (key === 'ArrowDown' ? 1 : -1) + menu.count) % menu.count);
  else if (key === 'Enter') menu.pick(menu.id);
  else if (key === 'Escape') menu.setDismissed(true);
  else return false;
  return true;
};

/**
 * Selects the #mention right before the caret, so the Backspace that follows removes it whole; the browser itself deletes the selection, which keeps undo working.
 * @param textarea The composer's textarea.
 * @param draft The draft.
 * @param ids The ids the # menu offers.
 * @param event The Backspace key event.
 */
const selectMention = (
  textarea: HTMLTextAreaElement | null,
  draft: string,
  ids: ReadonlySet<string>,
  event: KeyboardEvent<HTMLElement>,
) => {
  if (textarea === null || event.nativeEvent.isComposing || event.altKey || event.metaKey) return;
  if (event.ctrlKey || textarea.selectionStart !== textarea.selectionEnd) return;
  const mention = mentionBefore(draft, textarea.selectionStart, ids);
  if (mention !== undefined) textarea.setSelectionRange(mention.start, mention.end);
};
