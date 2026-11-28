import { ROW_BUTTON, StatusIcon } from '#ui/data-display/index';
import { BubbleChatIcon, Icon, PinIcon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { type ThreadList, type ThreadRow, WORKSPACE } from './types';

const ROW = cn(
  ROW_BUTTON,
  'relative grid grid-cols-[14px_minmax(0,1fr)_auto] gap-x-2 rounded-[8px] px-2.5 pt-[7px] pb-2 text-start hover-fine:hover:bg-hover',
);
const SELECTED = 'bg-selected hover-fine:hover:bg-selected';
/** The dashed rule between rows, skipped next to the selected one. */
export const RULE =
  'before:absolute before:start-8 before:end-2.5 before:top-0 before:border-t before:border-dashed before:border-rule';
export const GROUP =
  'm-0 px-2.5 pt-3.5 pb-1 text-label font-medium tracking-[0.5px] text-muted uppercase';

/** The pinned workspace thread at the top of the list. */
export const WorkspaceRow = ({
  workspace,
  selected,
  onOpen,
}: {
  workspace: ThreadList['workspace'];
  selected: boolean;
  onOpen: (id: string) => void;
}) => (
  <button
    type="button"
    data-thread
    aria-current={selected || undefined}
    onClick={() => {
      onOpen(WORKSPACE);
    }}
    className={cn(ROW, selected && SELECTED)}
  >
    <Icon icon={BubbleChatIcon} size={14} className="mt-[3px] text-ink" />
    <span className="flex items-center gap-1.5 text-body text-ink">
      Workspace
      <Icon icon={PinIcon} size={14} className="size-3 text-muted" label="Pinned" />
    </span>
    <span className="text-meta leading-5 text-muted">{workspace.time}</span>
    <span className="col-span-2 col-start-2 truncate text-meta text-muted">{workspace.last}</span>
  </button>
);

const RunRow = ({
  row,
  selected,
  ruled,
  onOpen,
}: {
  row: ThreadRow;
  selected: boolean;
  ruled: boolean;
  onOpen: (id: string) => void;
}) => (
  <li>
    <button
      type="button"
      data-thread
      aria-current={selected || undefined}
      onClick={() => {
        onOpen(row.ticket);
      }}
      className={cn(ROW, ruled && RULE, selected && SELECTED)}
    >
      <StatusIcon state={row.state} className="mt-[3px] size-3.5 [&_svg]:size-3.5" />
      <span className="truncate text-body text-ink">{row.title}</span>
      <span className="flex items-center gap-1.5 text-meta leading-5 text-muted">
        {row.unread === true ? (
          <span className="size-1.5 rounded-full bg-run">
            <span className="sr-only">Unread</span>
          </span>
        ) : null}
        {row.time}
      </span>
      <span className="col-span-2 col-start-2 truncate text-meta text-muted">
        <span className="font-mono text-[11.5px]">{row.ticket}</span> · {row.line}
      </span>
    </button>
  </li>
);

/** One labelled group of run threads, e.g. Today or Yesterday. */
export const RunGroup = ({
  label,
  rows,
  selected,
  onOpen,
}: {
  label: string;
  rows: readonly ThreadRow[];
  selected: string;
  onOpen: (id: string) => void;
}) => {
  const at = rows.findIndex((row) => row.ticket === selected);
  return (
    <>
      <p className={GROUP} aria-hidden="true">
        {label}
      </p>
      <ul aria-label={label} className="m-0 list-none p-0">
        {rows.map((row, i) => (
          <RunRow
            key={row.ticket}
            row={row}
            selected={i === at}
            ruled={i > 0 && i !== at && i - 1 !== at}
            onOpen={onOpen}
          />
        ))}
      </ul>
    </>
  );
};
