import { useState } from 'react';
import { Button } from '#ui/button/index';
import { StatePage } from '#ui/feedback/index';
import type { SelectOption } from '#ui/field/index';
import { Pagination } from '#ui/navigation/index';
import { FilterChip, FilterRow, PickOne } from '#ui/picker/index';
import { Figure } from '#ui/screens/figures/index';
import { type Editing, PageTitle } from '#ui/screens/settings/sections/settings-rows';
import { changesOf } from '#ui/screens/settings/settings-logic';
import type { AuditData, AuditKind, AuditQuery, AuditSince } from '#ui/screens/settings/types';
import { AuditTable, KIND_LABEL } from './audit-table';

const KINDS = (
  ['setting', 'member', 'invitation', 'key'] as const satisfies readonly AuditKind[]
).map((kind) => ({ value: kind, label: KIND_LABEL[kind] }));

const SINCE_LABEL = {
  day: 'Last 24 hours',
  week: 'Last 7 days',
  month: 'Last 30 days',
  quarter: 'Last 90 days',
} as const satisfies Record<AuditSince, string>;

const SINCE = (['day', 'week', 'month', 'quarter'] as const satisfies readonly AuditSince[]).map(
  (since) => ({ value: since, label: SINCE_LABEL[since] }),
);

type OneFilterProps = {
  label: string;
  value: string | undefined;
  options: readonly SelectOption[];
  onPick: (value: string | undefined) => void;
};

/**
 * One filter pill whose panel picks one of its options; Apply sets the pick, and the cross clears it.
 * @param props The filter's name, its value, the options and what a change does.
 * @returns The pill.
 */
const OneFilter = ({ label, value, options, onPick }: OneFilterProps) => {
  const [draft, setDraft] = useState(value ?? '');
  return (
    <FilterChip
      label={label}
      value={options.find((option) => option.value === value)?.label}
      applyDisabled={draft === '' || draft === value}
      onOpenChange={(open) => {
        if (open) setDraft(value ?? '');
      }}
      onApply={() => {
        onPick(draft);
      }}
      onClear={() => {
        onPick(undefined);
      }}
    >
      <PickOne
        label={label}
        value={draft}
        options={options}
        onValueChange={setDraft}
        placeholder={`Choose a ${label.toLowerCase()}`}
      />
    </FilterChip>
  );
};

/**
 * What shows in place of the table when no change is kept: nothing in the reach of the date, or nothing that matches the person or kind picked.
 * @param props The query and what clearing the filters does.
 * @returns The empty state.
 */
const NoChanges = ({ query, onClear }: { query: AuditQuery; onClear: () => void }) => {
  if (query.person !== undefined || query.kind !== undefined) {
    return (
      <StatePage
        size="section"
        className="pt-6"
        figure={<Figure name="sieve" label="A sieve with nothing caught in it" />}
        title="No changes match these filters"
        action={<Button onClick={onClear}>Clear filters</Button>}
      >
        Try another person or kind, or a longer time.
      </StatePage>
    );
  }
  return (
    <StatePage
      size="section"
      className="pt-6"
      figure={<Figure name="drawer" label="An empty filing drawer" />}
      title={
        query.since === undefined
          ? 'No changes yet'
          : `No changes in the ${SINCE_LABEL[query.since].toLowerCase()}`
      }
    >
      A change to a setting, a member or an invitation shows here once someone makes it.
    </StatePage>
  );
};

export type AuditSectionProps = {
  /** The page on screen; left out when it did not load. */
  data: AuditData | undefined;
  editing: Editing;
  /** Below about 700px Who and Kind hide. */
  narrow: boolean;
  onQuery: (query: AuditQuery) => void;
  onRetry: () => void;
};

/**
 * Every change to settings, members and invitations, newest first, with who made it: filters by person, kind and date, the changes kept, and the pager; a filter or a page loads the log anew through `onQuery`.
 * @param props The page, the editing state, read only for the title's locked line, the layout and the handlers.
 * @returns The Audit log page.
 */
export const AuditSection = ({ data, editing, narrow, onQuery, onRetry }: AuditSectionProps) => {
  const title = (
    <PageTitle title="Audit log" editing={{ ...editing, readOnly: false }}>
      Every change to settings, members and invitations, by whom, from the web or the CLI. Members’
      own keys and preferences are not logged here.
    </PageTitle>
  );
  if (data === undefined) {
    return (
      <>
        {title}
        <StatePage
          size="section"
          className="pt-6"
          figure={<Figure name="plug" label="A plug pulled from its socket" />}
          title="The audit log didn’t load"
          action={<Button onClick={onRetry}>Retry</Button>}
        >
          The server didn’t answer. Nothing was changed.
        </StatePage>
      </>
    );
  }
  const { query, count, rows, people } = data;
  const filter = (next: Partial<AuditQuery>) => {
    onQuery({ ...query, ...next, page: 1 });
  };
  const cleared = { person: undefined, kind: undefined, since: undefined };
  return (
    <>
      {title}
      <FilterRow
        className="mt-5 mb-3"
        active={query.person !== undefined || query.kind !== undefined || query.since !== undefined}
        onClearAll={() => {
          filter(cleared);
        }}
        end={changesOf(count)}
      >
        <OneFilter
          label="Person"
          value={query.person}
          options={people}
          onPick={(person) => {
            filter({ person });
          }}
        />
        <OneFilter
          label="Kind"
          value={query.kind}
          options={KINDS}
          onPick={(value) => {
            filter({ kind: KINDS.find((kind) => kind.value === value)?.value });
          }}
        />
        <OneFilter
          label="Date"
          value={query.since}
          options={SINCE}
          onPick={(value) => {
            filter({ since: SINCE.find((since) => since.value === value)?.value });
          }}
        />
      </FilterRow>
      {rows.length === 0 ? (
        <NoChanges
          query={query}
          onClear={() => {
            filter(cleared);
          }}
        />
      ) : (
        <>
          <AuditTable rows={rows} narrow={narrow} />
          <Pagination
            page={query.page}
            size={query.size}
            total={count}
            noun="changes"
            label="Pages of changes"
            className="ps-0 pe-0"
            onPageChange={(page) => {
              onQuery({ ...query, page });
            }}
            onSizeChange={(size) => {
              onQuery({ ...query, size, page: 1 });
            }}
          />
        </>
      )}
    </>
  );
};
