import { useEffect, useRef } from 'react';
import { Button } from '#ui/button/index';
import { Cancel01Icon, Icon, Search01Icon } from '#ui/icon/index';
import { Kbd, Tab, TabList, Tabs } from '#ui/navigation/index';
import { PageHeader } from '#ui/screens/frame/index';

export type RunsTab = 'all' | 'queued' | 'running' | 'waiting' | 'failed';

const TABS = [
  ['all', 'All'],
  ['queued', 'Queued'],
  ['running', 'Running'],
  ['waiting', 'Waiting'],
  ['failed', 'Failed'],
] as const satisfies readonly (readonly [RunsTab, string])[];

const isTab = (value: string): value is RunsTab => TABS.some(([tab]) => tab === value);

export type RunsHeaderProps = {
  tab: RunsTab;
  onTabChange: (tab: RunsTab) => void;
  /** Left out while loading or when there are no runs at all. */
  counts?: Readonly<Record<RunsTab, number>> | undefined;
  query: string;
  onQueryChange: (query: string) => void;
};

/** "/" jumps to the search field from anywhere on the page. */
export const useSlashFocus = () => {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.target instanceof HTMLInputElement) return;
      if (event.target instanceof HTMLTextAreaElement) return;
      event.preventDefault();
      field.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, []);
  return field;
};

export const RunsHeader = ({ tab, onTabChange, counts, query, onQueryChange }: RunsHeaderProps) => {
  const field = useSlashFocus();
  return (
    <PageHeader
      end={
        <div className="flex h-7 w-55 items-center @max-lg:w-32 gap-1.5 rounded-control bg-panel ps-2 pe-1.5 text-body inset-ring-[0.5px] inset-ring-faint focus-within:inset-ring-1 focus-within:inset-ring-focus focus-within:ring-3 focus-within:ring-focus/18">
          <Icon icon={Search01Icon} size={14} className="text-faint" />
          <input
            ref={field}
            aria-label="Search runs"
            value={query}
            placeholder="Search runs"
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
      }
    >
      <h1 className="m-0 me-2 shrink-0 text-body font-medium text-ink">Runs</h1>
      <Tabs
        className="-my-1 min-w-0 overflow-x-auto py-1 [scrollbar-width:none]"
        value={tab}
        onValueChange={(next) => {
          if (isTab(next)) onTabChange(next);
        }}
      >
        <TabList label="Run status" className="w-max px-0.5">
          {TABS.map(([value, label]) => (
            <Tab key={value} value={value} count={counts?.[value]}>
              {label}
            </Tab>
          ))}
        </TabList>
      </Tabs>
    </PageHeader>
  );
};
