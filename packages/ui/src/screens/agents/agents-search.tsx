import { Button } from '#ui/button/index';
import { Cancel01Icon, Icon, Search01Icon } from '#ui/icon/index';
import { Kbd } from '#ui/navigation/index';
import { useSlashFocus } from '#ui/screens/runs/index';
import type { AgentsTab } from './types';

export type AgentsSearchProps = {
  tab: AgentsTab;
  query: string;
  onQueryChange: (query: string) => void;
  /** Enter in the memory search: the server searches the words. */
  onSubmit: () => void;
};

/**
 * The header search: agents filter as you type, memory is searched on Enter; "/" jumps here.
 * @param props The tab, the words and their handlers.
 * @returns The search field.
 */
export const AgentsSearch = ({ tab, query, onQueryChange, onSubmit }: AgentsSearchProps) => {
  const field = useSlashFocus();
  const label = tab === 'agents' ? 'Search agents' : 'Search memory';
  return (
    <div className="flex h-7 w-70 items-center max-md:w-40 gap-1.5 rounded-control bg-panel ps-2 pe-1.5 text-body inset-ring-[0.5px] inset-ring-faint focus-within:inset-ring-1 focus-within:inset-ring-focus focus-within:ring-3 focus-within:ring-focus/18">
      <Icon icon={Search01Icon} size={14} className="text-faint" />
      <input
        ref={field}
        aria-label={label}
        value={query}
        placeholder={tab === 'agents' ? label : 'Search memory, then Enter'}
        maxLength={500}
        onChange={(event) => {
          onQueryChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && tab === 'memory') onSubmit();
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
};
