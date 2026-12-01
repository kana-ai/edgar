import { useState } from 'react';
import { FilterChip, FilterRow, PickOne } from '#ui/picker/index';
import { choicesOf } from './agents-logic';
import type { AgentFilters, AgentRow } from './types';

type Choice = { readonly value: string; readonly label: string };

const ACTIVITY = [
  { value: 'active', label: 'Worked this week' },
  { value: 'idle', label: 'Idle this week' },
] as const satisfies readonly Choice[];

type AgentFilterProps = {
  label: string;
  placeholder: string;
  value: string | undefined;
  /** The words the pill shows for the value set; the value itself when left out. */
  shown?: string | undefined;
  choices: readonly Choice[];
  onPick: (value: string) => void;
  onClear: () => void;
};

/**
 * One filter's pill, as on Runs: its panel starts from the value set, and Apply sets the value picked.
 * @param props The filter's name, its value, its choices and its handlers.
 * @returns The pill.
 */
const AgentFilter = ({
  label,
  placeholder,
  value,
  shown,
  choices,
  onPick,
  onClear,
}: AgentFilterProps) => {
  const [draft, setDraft] = useState(value ?? '');
  return (
    <FilterChip
      label={label}
      value={shown ?? value}
      applyDisabled={draft === '' || draft === value}
      onOpenChange={(open) => {
        if (open) setDraft(value ?? '');
      }}
      onApply={() => {
        onPick(draft);
      }}
      onClear={onClear}
    >
      <PickOne
        label={label}
        value={draft}
        options={choices}
        onValueChange={setDraft}
        placeholder={placeholder}
      />
    </FilterChip>
  );
};

const isActivity = (value: string): value is 'active' | 'idle' =>
  value === 'active' || value === 'idle';

export type AgentsFilterBarProps = {
  /** Every agent, for the choices each filter offers. */
  agents: readonly AgentRow[];
  filters: AgentFilters;
  onFiltersChange: (filters: AgentFilters) => void;
  /** The tally at the row's end. */
  summary: string;
};

/**
 * The Agents filter row: what it runs on, its model and whether it worked this week, Clear filters once one is set, and the tally.
 * @param props Every agent, the filters set, their handler and the tally.
 * @returns The row.
 */
export const AgentsFilterBar = ({
  agents,
  filters,
  onFiltersChange,
  summary,
}: AgentsFilterBarProps) => {
  const set = (next: AgentFilters) => {
    onFiltersChange(next);
  };
  return (
    <FilterRow
      active={Object.values(filters).some((value) => value !== undefined)}
      onClearAll={() => {
        set({});
      }}
      end={summary}
      className="shrink-0 px-4 pt-1 pb-2"
    >
      <AgentFilter
        label="Runs on"
        placeholder="Choose a runtime"
        value={filters.runtime}
        choices={choicesOf(agents, 'runtime')}
        onPick={(runtime) => {
          set({ ...filters, runtime });
        }}
        onClear={() => {
          set({ ...filters, runtime: undefined });
        }}
      />
      <AgentFilter
        label="Model"
        placeholder="Choose a model"
        value={filters.model}
        choices={choicesOf(agents, 'model')}
        onPick={(model) => {
          set({ ...filters, model });
        }}
        onClear={() => {
          set({ ...filters, model: undefined });
        }}
      />
      <AgentFilter
        label="Activity"
        placeholder="Choose one"
        value={filters.activity}
        shown={ACTIVITY.find((choice) => choice.value === filters.activity)?.label}
        choices={ACTIVITY}
        onPick={(activity) => {
          if (isActivity(activity)) set({ ...filters, activity });
        }}
        onClear={() => {
          set({ ...filters, activity: undefined });
        }}
      />
    </FilterRow>
  );
};
