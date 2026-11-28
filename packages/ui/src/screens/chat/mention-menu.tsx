import { ROW_BUTTON, StatusIcon } from '#ui/data-display/index';
import { Kbd } from '#ui/navigation/index';
import { cn } from '#ui/styling/index';
import type { Mention } from './types';

export type MentionMenuProps = {
  items: readonly Mention[];
  active: number;
  /** The composer sits in a tray with the run line, so the input is inset by the tray's padding. */
  tray: boolean;
  onPick: (id: string) => void;
};

const GROUPS: readonly Mention['group'][] = ['Tickets', 'Runs'];

/**
 * The # picker over the composer, spanning the composer's input edge to edge: tickets and runs with their status.
 * The focus stays in the composer, so the highlighted row is announced through a live line.
 */
export const MentionMenu = ({ items, active, tray, onPick }: MentionMenuProps) => {
  const current = items[active];
  return (
    <div
      data-mention-menu=""
      className={cn(
        '@container absolute bottom-[calc(100%+6px)] z-10 rounded-[12px] bg-panel p-1 shadow-pop',
        tray ? 'inset-x-1' : 'inset-x-0',
      )}
    >
      {GROUPS.map((group) => {
        const rows = items.filter((item) => item.group === group);
        if (rows.length === 0) return null;
        return (
          <div key={group}>
            <p
              id={`mention-${group}`}
              className="m-0 px-2 pt-2 pb-1 text-label font-medium tracking-[0.5px] text-muted uppercase"
            >
              {group}
            </p>
            <ul aria-labelledby={`mention-${group}`} className="m-0 list-none p-0">
              {rows.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-current={current?.id === item.id || undefined}
                    onMouseDown={(event) => {
                      /* Keeps the focus in the composer while picking. */
                      event.preventDefault();
                    }}
                    onClick={() => {
                      onPick(item.id);
                    }}
                    className={cn(
                      ROW_BUTTON,
                      'grid h-[34px] grid-cols-[14px_minmax(0,auto)_minmax(0,1fr)] items-center gap-x-2.5 rounded-[7px] px-2 text-start text-body text-ink @md:grid-cols-[14px_120px_minmax(0,1fr)_auto]',
                      current?.id === item.id && 'bg-selected',
                    )}
                  >
                    <StatusIcon state={item.state} className="size-3.5 [&_svg]:size-3.5" />
                    <span className="truncate font-mono text-meta leading-5 text-muted">
                      {item.id}
                    </span>
                    <span className="truncate">{item.title}</span>
                    <span className="hidden max-w-30 truncate text-meta text-muted @md:block">
                      {item.meta}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      <output className="sr-only">
        {current === undefined
          ? ''
          : `${current.id} ${current.title}, ${active + 1} of ${items.length}`}
      </output>
      <p className="m-0 mt-1 flex h-8 items-center gap-3.5 border-t-[0.5px] border-line px-2 text-meta text-muted">
        <span className="inline-flex items-center gap-1">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> move
        </span>
        <span className="inline-flex items-center gap-1">
          <Kbd>↵</Kbd> insert
        </span>
        <span className="inline-flex items-center gap-1">
          <Kbd>Esc</Kbd> close
        </span>
      </p>
    </div>
  );
};
