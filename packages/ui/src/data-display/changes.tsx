import { File01Icon, Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { DiffBody, type DiffLine } from './diff';
import { formatAdded, formatRemoved } from './format';
import { KindTile } from './kind-tile';
import { DASHED_RULE, ROW_BUTTON, ruledAt } from './rules';

export type ChangedFile = { path: string; added: number; removed: number };

export type ChangesProps = {
  files: readonly ChangedFile[];
  /** The selected file's path; when it is not among `files`, no diff is shown. */
  selectedKey: string;
  onSelect: (key: string) => void;
  /** The lines shown for the selected file. */
  lines: readonly DiffLine[];
  /** A closing line under the diff, e.g. "Round 2 is still reviewing these changes". */
  note?: string | undefined;
  className?: string | undefined;
};

const Counts = ({ file }: { file: ChangedFile }) => (
  <>
    <span className="font-medium text-add">{formatAdded(file.added)}</span>
    {file.removed > 0 && (
      <span className="font-medium text-del">{formatRemoved(file.removed)}</span>
    )}
  </>
);

/** The Changes tab: the changed files on the left, the selected file's diff on the right; in a box of fixed height each column scrolls on its own, and in the diff only the code scrolls under the file's header. */
export const Changes = ({ files, selectedKey, onSelect, lines, note, className }: ChangesProps) => {
  const selectedIndex = files.findIndex((file) => file.path === selectedKey);
  const selected = files[selectedIndex];
  return (
    <div
      className={cn(
        'grid grid-cols-[300px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] items-start gap-4',
        className,
      )}
    >
      <ul aria-label="Changed files" className="m-0 max-h-full list-none overflow-y-auto p-0">
        {files.map((file, i) => (
          <li key={file.path} className={cn('relative', ruledAt(i, selectedIndex) && DASHED_RULE)}>
            <button
              type="button"
              aria-current={i === selectedIndex || undefined}
              onClick={() => {
                onSelect(file.path);
              }}
              className={cn(
                ROW_BUTTON,
                'flex h-8 items-center gap-2 px-2.5 text-meta tabular-nums',
                i === selectedIndex ? 'bg-selected' : 'hover-fine:hover:bg-hover',
              )}
            >
              <KindTile tone="tool">
                <Icon icon={File01Icon} size={14} />
              </KindTile>
              <span className="min-w-0 flex-1 truncate text-start font-mono text-ink">
                {file.path}
              </span>
              <Counts file={file} />
            </button>
          </li>
        ))}
      </ul>
      {selected !== undefined && (
        <figure className="m-0 flex max-h-full min-h-0 flex-col overflow-hidden rounded-[10px] border border-line font-mono text-meta leading-5">
          <figcaption className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2.5 text-meta text-ink tabular-nums">
            <span className="min-w-0 flex-1 truncate">{selected.path}</span>
            <span className="flex gap-2 font-sans">
              <Counts file={selected} />
            </span>
          </figcaption>
          <DiffBody lines={lines} className="min-h-0 flex-1" />
          {note !== undefined && (
            <p className="m-0 flex h-7 shrink-0 items-center border-t border-line px-2.5 font-sans text-meta text-muted">
              {note}
            </p>
          )}
        </figure>
      )}
    </div>
  );
};
