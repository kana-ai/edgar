import { Button } from '#ui/button/index';
import { StatePage } from '#ui/feedback/index';
import { Figure } from '#ui/screens/figures/index';
import { Skeleton } from '#ui/screens/frame/index';

const SKELETON_GROUPS = [
  [90, [150, 120, 160, 130]],
  [100, [170, 140]],
] as const;

/**
 * Skeleton rows in the table's own columns and groups.
 * @param props What is loading, for screen readers.
 * @returns The skeleton.
 */
export const AgentsSkeleton = ({ label = 'Loading agents' }: { label?: string | undefined }) => (
  <output aria-busy="true" aria-label={label} className="block px-5 pt-4">
    {SKELETON_GROUPS.map(([head, rows]) => (
      <div key={head} className="mb-2">
        <Skeleton width={head} className="my-3" />
        {rows.map((width) => (
          <div key={width} className="flex h-13 items-center gap-6">
            <Skeleton width={24} />
            <div className="flex flex-1 flex-col gap-1.5">
              <Skeleton width={width} />
              <Skeleton width={width + 150} />
            </div>
            <Skeleton width={96} />
            <Skeleton width={44} />
          </div>
        ))}
      </div>
    ))}
  </output>
);

export const AgentsFailed = ({ onRetry }: { onRetry: () => void }) => (
  <StatePage
    className="pt-27.5"
    figure={<Figure name="plug" label="A plug pulled from its socket" />}
    title="Agents didn’t load"
    action={<Button onClick={onRetry}>Retry</Button>}
  >
    The server didn’t answer. Runs keep going with the agents they have.
  </StatePage>
);

/**
 * Nothing left after the search and the filters: what narrowed it, and one way back to every agent.
 * @param props The words searched, empty when only filters narrowed the list, whether a filter is set, and the handler that clears both.
 * @returns The filtered empty state.
 */
export const AgentsNoMatch = ({
  query,
  filtered,
  onClear,
}: {
  query: string;
  filtered: boolean;
  onClear: () => void;
}) => (
  <StatePage
    className="pt-25"
    figure={<Figure name="sieve" label="A sieve with nothing caught in it" />}
    title={query === '' ? 'No agent matches these filters' : `No agent matches “${query}”`}
    action={
      <Button onClick={onClear}>
        {query === '' || filtered ? 'Show every agent' : 'Clear search'}
      </Button>
    }
  >
    {query === ''
      ? 'Clear the filters to see every agent.'
      : 'Search covers each agent’s name and role.'}
  </StatePage>
);

/**
 * The agents tab before any agent exists: where standing and temporary agents come from, and a way to the runs that make them.
 * @param props The handler that opens Runs.
 * @returns The empty state.
 */
export const AgentsNone = ({ onOpenRuns }: { onOpenRuns: () => void }) => (
  <StatePage
    className="pt-25"
    figure={<Figure name="drawer" label="An empty filing drawer" />}
    title="No agents yet"
    action={<Button onClick={onOpenRuns}>Open Runs</Button>}
  >
    Standing agents come from {'agents/<name>/AGENT.md'} in a repository. A run makes temporary ones
    for its task.
  </StatePage>
);
