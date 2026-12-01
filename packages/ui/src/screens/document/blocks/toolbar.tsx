import { useState } from 'react';
import { Button } from '#ui/button/index';
import { Cancel01Icon, Icon, Search01Icon } from '#ui/icon/index';
import { Kbd } from '#ui/navigation/index';
import { FilterRow, PickFilter } from '#ui/picker/index';
import { resolveHref, withParams } from '#ui/screens/document/links';
import type { ScreenContext, ScreenToolbar } from '#ui/screens/document/types';
import { useSlashFocus } from '#ui/screens/runs/runs-header';

/**
 * Sets one name in the query and goes back to the first page.
 * @param context The query and the router.
 * @param name The name.
 * @param value Its value; empty drops it.
 * @returns Nothing.
 */
const setParam = (context: ScreenContext, name: string, value: string) => {
  context.onNavigate(
    withParams(context.query, [
      [name, value],
      ['page', ''],
    ]),
  );
};

/**
 * The search box: what is typed is searched on Enter, "/" jumps to it, and its cross clears it.
 * @param props The search, the page's context.
 * @returns The box.
 */
const SearchBox = ({
  search,
  context,
}: {
  search: NonNullable<ScreenToolbar['search']>;
  context: ScreenContext;
}) => {
  const field = useSlashFocus();
  const [draft, setDraft] = useState(search.value);
  return (
    <div className="flex h-7 w-55 items-center gap-1.5 rounded-control bg-panel ps-2 pe-1.5 text-body inset-ring-[0.5px] inset-ring-faint focus-within:inset-ring-1 focus-within:inset-ring-focus focus-within:ring-3 focus-within:ring-focus/18 max-md:w-full">
      <Icon icon={Search01Icon} size={14} className="text-faint" />
      <input
        ref={field}
        type="search"
        aria-label={search.placeholder}
        value={draft}
        placeholder={search.placeholder}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') setParam(context, search.name, draft.trim());
        }}
        className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-body text-ink outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
      />
      {draft === '' ? (
        <Kbd>/</Kbd>
      ) : (
        <Button
          variant="quiet"
          iconOnly={{ label: 'Clear search' }}
          startIcon={<Icon icon={Cancel01Icon} size={14} className="text-muted" />}
          className="size-5 rounded-[5px]"
          onClick={() => {
            setDraft('');
            if (search.value !== '') setParam(context, search.name, '');
          }}
        />
      )}
    </div>
  );
};

/**
 * A search box and filter pills over a list: each sets its name in the query and drops the page; Clear filters goes to the toolbar's clear link.
 * @param props The toolbar and the page's context.
 * @returns The row.
 */
export const ToolbarBlock = ({
  toolbar,
  context,
}: {
  toolbar: ScreenToolbar;
  context: ScreenContext;
}) => {
  const { clear } = toolbar;
  return (
    <FilterRow
      active={clear !== undefined}
      onClearAll={() => {
        if (clear !== undefined) context.onNavigate(resolveHref(clear, ''));
      }}
    >
      {toolbar.search === undefined ? null : (
        <SearchBox search={toolbar.search} context={context} />
      )}
      {toolbar.filters.map((filter) => (
        <PickFilter
          key={filter.name}
          label={filter.label}
          placeholder={`Choose ${filter.label.toLowerCase()}`}
          value={filter.value}
          shown={filter.options.find((option) => option.value === filter.value)?.label}
          choices={filter.options.map(({ value, label }) => ({ value, label }))}
          onPick={(value) => {
            setParam(context, filter.name, value);
          }}
          onClear={() => {
            setParam(context, filter.name, '');
          }}
        />
      ))}
    </FilterRow>
  );
};
