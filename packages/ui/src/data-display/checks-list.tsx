import { cn } from '#ui/styling/index';
import { CodeWell } from './code-well';
import { formatDuration } from './format';
import { DASHED_RULE } from './rules';
import { type ShownState, StatusIcon } from './status';

export type Check = {
  id: string;
  name: string;
  durationSeconds: number;
  /** The check's output; shown under the name only in the failed group. */
  error?: string | undefined;
};

export type ChecksListProps = {
  failed: readonly Check[];
  passed: readonly Check[];
  /** The project's checks that have no result, listed last. */
  notRun?: readonly Check[] | undefined;
  /** The group titles' level; h2 where the list sits straight under the page title. */
  heading?: 'h2' | 'h3' | undefined;
  className?: string | undefined;
};

type CheckState = 'passed' | 'failed' | 'notRun';

/** How a group of checks reads: its title, its mark, and whether it shows output and time. */
type CheckLook = { title: string; icon: ShownState; showsOutput: boolean; showsTime: boolean };

/** A failed check opens with its output under the name; a passed one stays a single line; one not run has no time. */
const lookOf = (state: CheckState): CheckLook => {
  switch (state) {
    case 'failed':
      return { title: 'Failed', icon: 'failed', showsOutput: true, showsTime: true };
    case 'passed':
      return { title: 'Passed', icon: 'succeeded', showsOutput: false, showsTime: true };
    case 'notRun':
      return { title: 'Not run', icon: 'pending', showsOutput: false, showsTime: false };
    default:
      state satisfies never;
      throw new Error('unreachable');
  }
};

type GroupProps = { state: CheckState; checks: readonly Check[]; heading: 'h2' | 'h3' };

const Group = ({ state, checks, heading: Heading }: GroupProps) => {
  const { title, icon, showsOutput, showsTime } = lookOf(state);
  return (
    <section aria-label={title}>
      <Heading className="m-0 mt-2 flex h-8 items-center gap-1.5 px-2.5 text-body font-medium text-ink">
        {title}
        <span className="text-meta font-normal text-muted">{checks.length}</span>
      </Heading>
      <ul className="m-0 list-none p-0">
        {checks.map((check, i) => (
          <li
            key={check.id}
            className={cn(
              'relative grid min-h-8.5 grid-cols-[16px_minmax(0,1fr)_60px] gap-x-2.5 px-2.5 tabular-nums',
              showsOutput ? 'items-start pt-2 pb-2.5' : 'items-center',
              i > 0 && DASHED_RULE,
              i > 0 && 'before:start-9',
            )}
          >
            <StatusIcon state={icon} className={cn(showsOutput && 'mt-0.5')} />
            <div className="min-w-0">
              <p className="m-0 truncate text-body text-ink">{check.name}</p>
              {showsOutput && check.error !== undefined && (
                <CodeWell label={`${check.name} output`} end className="mt-2 text-bad">
                  {check.error}
                </CodeWell>
              )}
            </div>
            <span className="text-end text-meta leading-5 text-muted">
              {showsTime ? formatDuration(check.durationSeconds) : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
};

/** The Checks tab: failures first with their output, then passes as single lines, then the checks not run. */
export const ChecksList = ({
  failed,
  passed,
  notRun = [],
  heading = 'h3',
  className,
}: ChecksListProps) => (
  <div className={className}>
    {failed.length > 0 && <Group state="failed" checks={failed} heading={heading} />}
    {passed.length > 0 && <Group state="passed" checks={passed} heading={heading} />}
    {notRun.length > 0 && <Group state="notRun" checks={notRun} heading={heading} />}
  </div>
);
