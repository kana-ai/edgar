import type { Ref } from 'react';
import { Button } from '#ui/button/index';
import { Cancel01Icon, Icon, Search01Icon } from '#ui/icon/index';
import { Kbd } from '#ui/navigation/index';

export type ThreadSearchProps = {
  query: string;
  onQueryChange: (query: string) => void;
  ref: Ref<HTMLInputElement>;
};

/** The search over the thread list; "/" focuses it, the cross clears it. */
export const ThreadSearch = ({ query, onQueryChange, ref }: ThreadSearchProps) => (
  <div className="mx-3 mb-1 flex h-7 shrink-0 items-center gap-1.5 rounded-control bg-panel ps-2 pe-1.5 text-body inset-ring-[0.5px] inset-ring-faint focus-within:inset-ring-1 focus-within:inset-ring-focus focus-within:ring-3 focus-within:ring-focus/18">
    <Icon icon={Search01Icon} size={14} className="text-muted" />
    <input
      ref={ref}
      aria-label="Search threads"
      value={query}
      placeholder="Search threads"
      onChange={(event) => {
        onQueryChange(event.target.value);
      }}
      className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-body text-ink outline-none placeholder:text-muted"
    />
    {query === '' ? (
      <Kbd>/</Kbd>
    ) : (
      <Button
        variant="quiet"
        iconOnly={{ label: 'Clear search' }}
        startIcon={<Icon icon={Cancel01Icon} size={14} className="text-muted" />}
        className="size-5 rounded-[5px]"
        onClick={() => {
          onQueryChange('');
        }}
      />
    )}
  </div>
);
