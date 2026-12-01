import { FilterRow, type PickChoice, PickFilter } from '#ui/picker/index';
import { choicesOf } from './agents-logic';
import type { AgentFilters, AgentRow } from './types';

const ACTIVITY = [
  { value: 'active', label: 'Worked this week' },
  { value: 'idle', label: 'Idle this week' },
] as const satisfies readonly PickChoice[];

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
      <PickFilter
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
      <PickFilter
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
      <PickFilter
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
