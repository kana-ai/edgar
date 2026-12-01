import { useState } from 'react';
import { FilterChip, FilterRow, PickOne } from '#ui/picker/index';

export type FilterKey = 'project' | 'startedBy' | 'ticketOwner' | 'stage' | 'repository' | 'when';

/** The value each set filter shows in place of its name, e.g. { startedBy: 'Lena Roy' }. */
export type ActiveFilters = Readonly<Partial<Record<FilterKey, string>>>;

/** One value a filter's picker offers: what it sets and what it reads as. */
export type FilterChoice = { readonly value: string; readonly label: string };

/** What each filter's picker offers. */
export type FilterChoices = Readonly<Record<FilterKey, readonly FilterChoice[]>>;

/** A line under a filter's picker, such as why it offers less than it should. */
export type FilterNotes = Readonly<Partial<Record<FilterKey, string>>>;

const FILTERS = [
  ['project', 'Project', 'Choose a project'],
  ['startedBy', 'Started by', 'Choose a person'],
  ['ticketOwner', 'Ticket owner', 'Choose a person'],
  ['stage', 'Stage', 'Choose a stage'],
  ['repository', 'Repository', 'Choose a repository'],
  ['when', 'When', 'Choose a time'],
] as const satisfies readonly (readonly [FilterKey, string, string])[];

export type FilterBarProps = {
  filters: ActiveFilters;
  choices: FilterChoices;
  /** A line under some filters' pickers, such as that their choices did not load. */
  notes?: FilterNotes | undefined;
  /** Sets one filter to a value its picker offered. */
  onFilter: (key: FilterKey, value: string) => void;
  onClear: (key: FilterKey) => void;
  /** Clears every filter at once. */
  onClearAll: () => void;
  /** The tally at the row's end, e.g. "312 runs". */
  summary: string;
};

type RunFilterProps = {
  name: FilterKey;
  label: string;
  placeholder: string;
  /** The words of the value set, if any. */
  value: string | undefined;
  choices: readonly FilterChoice[];
  note: string | undefined;
  onFilter: FilterBarProps['onFilter'];
  onClear: FilterBarProps['onClear'];
};

/**
 * One filter's pill: its panel starts from the value set, and Apply sets the value picked. A note, when there is one, sits under the picker.
 * @param props The filter, its words, its choices and its handlers.
 * @returns The pill.
 */
const RunFilter = ({
  name,
  label,
  placeholder,
  value,
  choices,
  note,
  onFilter,
  onClear,
}: RunFilterProps) => {
  const current = choices.find((choice) => choice.label === value)?.value ?? '';
  const [draft, setDraft] = useState(current);
  return (
    <FilterChip
      label={label}
      value={value}
      applyDisabled={draft === '' || draft === current}
      onOpenChange={(open) => {
        if (open) setDraft(current);
      }}
      onApply={() => {
        onFilter(name, draft);
      }}
      onClear={() => {
        onClear(name);
      }}
    >
      {choices.length === 0 ? (
        <p className="m-0 text-body text-muted">Nothing to pick yet.</p>
      ) : (
        <PickOne
          label={label}
          value={draft}
          options={choices}
          onValueChange={setDraft}
          placeholder={placeholder}
        />
      )}
      {note === undefined ? null : <p className="m-0 mt-2 text-meta text-muted">{note}</p>}
    </FilterChip>
  );
};

/**
 * The Runs filter row: one pill per filter, Clear filters once one is set, and the tally. A filter with nothing to pick, no value set and no note is left out, since its panel could set nothing.
 * @param props The filters set, what each offers, the handlers and the tally.
 * @returns The row.
 */
export const FilterBar = ({
  filters,
  choices,
  notes,
  onFilter,
  onClear,
  onClearAll,
  summary,
}: FilterBarProps) => (
  <FilterRow
    active={Object.keys(filters).length > 0}
    onClearAll={onClearAll}
    end={summary}
    className="shrink-0 px-4 py-2"
  >
    {FILTERS.filter(
      ([key]) =>
        choices[key].length > 0 || filters[key] !== undefined || notes?.[key] !== undefined,
    ).map(([key, label, placeholder]) => (
      <RunFilter
        key={key}
        name={key}
        label={label}
        placeholder={placeholder}
        value={filters[key]}
        choices={choices[key]}
        note={notes?.[key]}
        onFilter={onFilter}
        onClear={onClear}
      />
    ))}
  </FilterRow>
);
