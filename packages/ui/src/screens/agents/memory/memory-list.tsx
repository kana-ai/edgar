import { ROW_BUTTON } from '#ui/data-display/index';
import { usePaged } from '#ui/navigation/index';
import type { MemoryEntry, MemoryResults } from '#ui/screens/agents/types';
import { cn } from '#ui/styling/index';

export type MemoryListProps = {
  results: MemoryResults;
  selectedId?: string | undefined;
  onSelect: (id: string) => void;
};

const Row = ({
  entry,
  selected,
  ruled,
  onSelect,
}: {
  entry: MemoryEntry;
  selected: boolean;
  ruled: boolean;
  onSelect: (id: string) => void;
}) => (
  <li className="relative">
    {ruled ? (
      <span
        aria-hidden="true"
        className="absolute inset-x-3 top-0 border-t border-dashed border-rule"
      />
    ) : null}
    <button
      type="button"
      aria-current={selected || undefined}
      onClick={() => {
        onSelect(entry.id);
      }}
      className={cn(
        ROW_BUTTON,
        'block px-3 py-2.5 text-start',
        selected ? 'bg-selected' : 'hover-fine:hover:bg-hover',
      )}
    >
      <span className="line-clamp-2 text-body break-words whitespace-pre-line text-ink">
        {entry.content}
      </span>
      <span className="mt-0.5 block text-meta text-muted">{`${entry.kind} · ${entry.project}`}</span>
    </button>
  </li>
);

/**
 * What a memory search found, best first, with why it matched on words only, a page at a time.
 * @param props The results and the selected entry.
 * @returns The list.
 */
export const MemoryList = ({ results, selectedId, onSelect }: MemoryListProps) => {
  const [entries, pager] = usePaged(results.entries, 'entries', 'ps-3 pe-0', 'Pages of memory');
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-4">
      <p className="m-0 px-3 pt-2 pb-1 text-meta text-muted">
        {`${results.entries.length} found for “${results.query}”, best first`}
      </p>
      {results.degraded === null ? null : (
        <p className="m-0 px-3 pb-1 text-meta text-muted">
          {`Matched on words only, since the meaning search did not answer (${results.degraded}).`}
        </p>
      )}
      <ul aria-label="Memory entries" className="m-0 list-none p-0">
        {entries.map((entry, i) => (
          <Row
            key={entry.id}
            entry={entry}
            selected={entry.id === selectedId}
            ruled={i > 0 && entry.id !== selectedId && entries[i - 1]?.id !== selectedId}
            onSelect={onSelect}
          />
        ))}
      </ul>
      {pager}
    </div>
  );
};
