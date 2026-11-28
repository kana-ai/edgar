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
          <div key={width} className="flex h-8.5 items-center gap-6">
            <Skeleton width={width} />
            <Skeleton width={width + 150} className="flex-1" />
            <Skeleton width={36} />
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
    action={<Button onClick={onRetry}>Try again</Button>}
  >
    The server didn’t answer. Runs keep going with the agents they have.
  </StatePage>
);

export const AgentsNoMatch = ({ query, onClear }: { query: string; onClear: () => void }) => (
  <StatePage
    className="pt-25"
    figure={<Figure name="sieve" label="A sieve with nothing caught in it" />}
    title={`No agent matches “${query}”`}
    action={<Button onClick={onClear}>Clear search</Button>}
  >
    Search covers each agent’s name and role.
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
    Standing agents come from .edgar/agents in a repository. A run makes temporary ones for its
    task.
  </StatePage>
);
