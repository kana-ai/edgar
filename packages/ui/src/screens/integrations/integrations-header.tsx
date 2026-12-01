import { Button } from '#ui/button/index';
import { Add01Icon, Cancel01Icon, Icon, RefreshIcon, Search01Icon } from '#ui/icon/index';
import { Kbd } from '#ui/navigation/index';
import { PageHeader } from '#ui/screens/frame/index';
import { useSlashFocus } from '#ui/screens/runs/index';

export type IntegrationsHeaderProps = {
  /** How many extensions; left out while loading or before the first. */
  count?: number | undefined;
  /** The search words; left out where there is nothing to search. */
  query?: string | undefined;
  onQueryChange?: ((query: string) => void) | undefined;
  /** Check all and Add extension; the loading, failed and first-run pages have neither. */
  actions: boolean;
  checking?: boolean | undefined;
  /** Buttons stay but do nothing while the connection is lost. */
  disabled?: boolean | undefined;
  onCheckAll: () => void;
  onAdd: () => void;
};

/**
 * The search field: extensions filter as you type, and "/" jumps here.
 * @param props The words and their handler.
 * @returns The field.
 */
const Search = ({
  query,
  onQueryChange,
}: {
  query: string;
  onQueryChange: (q: string) => void;
}) => {
  const field = useSlashFocus();
  return (
    <div className="flex h-7 w-55 items-center gap-1.5 rounded-control bg-panel ps-2 pe-1.5 text-body inset-ring-[0.5px] inset-ring-faint focus-within:inset-ring-1 focus-within:inset-ring-focus focus-within:ring-3 focus-within:ring-focus/18 max-md:w-32">
      <Icon icon={Search01Icon} size={14} className="text-faint" />
      <input
        ref={field}
        aria-label="Search integrations"
        value={query}
        placeholder="Search"
        maxLength={200}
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
};

export const IntegrationsHeader = ({
  count,
  query,
  onQueryChange,
  actions,
  checking = false,
  disabled = false,
  onCheckAll,
  onAdd,
}: IntegrationsHeaderProps) => (
  <PageHeader
    end={
      <>
        {query === undefined || onQueryChange === undefined ? null : (
          <Search query={query} onQueryChange={onQueryChange} />
        )}
        {actions ? (
          <>
            <Button
              busy={checking}
              disabled={disabled}
              className="min-w-24 max-md:min-w-0"
              startIcon={<Icon icon={RefreshIcon} size={14} />}
              onClick={onCheckAll}
            >
              <span className="max-md:sr-only">Check all</span>
            </Button>
            <Button
              variant="primary"
              disabled={disabled}
              startIcon={<Icon icon={Add01Icon} size={14} />}
              onClick={onAdd}
            >
              <span className="max-md:sr-only">Add extension</span>
            </Button>
          </>
        ) : null}
      </>
    }
  >
    <h1 className="m-0 flex shrink-0 items-center gap-1.5 text-body font-medium text-ink">
      Integrations
      {count === undefined ? null : (
        <span className="text-meta font-normal text-muted">{count}</span>
      )}
    </h1>
  </PageHeader>
);
