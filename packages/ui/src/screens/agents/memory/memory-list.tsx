import { LoadMore, ROW_BUTTON } from '#ui/data-display/index';
import type { MemoryEntry, MemoryResults } from '#ui/screens/agents/types';
import { cn } from '#ui/styling/index';

/** Load more under the results, while the search has a next page. */
export type MemoryMore = { readonly busy: boolean; readonly onLoad: () => void };

export type MemoryListProps = {
  results: MemoryResults;
  more?: MemoryMore | undefined;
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
 * What a memory search found, best first, with why it matched on words only and Load more.
 * @param props The results, the next page and the selected entry.
 * @returns The list.
 */
export const MemoryList = ({ results, more, selectedId, onSelect }: MemoryListProps) => {
  const { entries } = results;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-4">
      <p className="m-0 px-3 pt-2 pb-1 text-meta text-muted">
        {`${entries.length}${more === undefined ? '' : '+'} found for “${results.query}”, best first`}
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
      {more === undefined ? null : <LoadMore busy={more.busy} onLoad={more.onLoad} />}
    </div>
  );
};
