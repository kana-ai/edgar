import { Icon, Tick02Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';

/** Where a run is in its stages; `current` is -1 before the first one starts. */
export type StageProgress = {
  readonly names: readonly string[];
  readonly current: number;
  /** Waiting on a person, or working again. */
  readonly tone: 'wait' | 'run';
  /** The short note at the end of the current stage, e.g. "Asked a question". */
  readonly note?: string | undefined;
};

type Mark = 'done' | 'wait' | 'run' | 'todo';

const markOf = (index: number, progress: StageProgress): Mark => {
  if (index < progress.current) return 'done';
  if (index > progress.current) return 'todo';
  return progress.tone;
};

const MARK = {
  done: 'bg-run text-on-run',
  wait: 'border-[1.5px] border-wait',
  run: 'border-[1.5px] border-run border-e-transparent motion-safe:animate-spin',
  todo: 'border-[1.5px] border-faint opacity-60',
} as const satisfies Record<Mark, string>;

const NOTE = { done: '', wait: 'text-wait', run: 'text-run', todo: '' } as const satisfies Record<
  Mark,
  string
>;

/** The six stages in a grey well: done ones ticked, the current one ringed, the rest faint. */
export const StageList = ({
  progress,
  heading: Heading = 'h3',
}: {
  progress: StageProgress;
  /** h2 where the list sits straight under the page title. */
  heading?: 'h2' | 'h3';
}) => (
  <div>
    <Heading className="m-0 mb-1.5 text-meta font-medium text-muted">Stages</Heading>
    <ol className="m-0 flex list-none flex-col rounded-[10px] bg-wash p-1">
      {progress.names.map((name, i) => {
        const mark = markOf(i, progress);
        return (
          <li
            key={name}
            aria-current={mark === 'wait' || mark === 'run' ? 'step' : undefined}
            className={cn(
              'flex h-7 items-center gap-2.5 px-2 text-body',
              mark === 'wait' || mark === 'run' ? 'text-ink' : 'text-muted',
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'inline-flex size-[15px] shrink-0 items-center justify-center rounded-full',
                MARK[mark],
              )}
            >
              {mark === 'done' ? <Icon icon={Tick02Icon} size={14} className="size-2.5" /> : null}
            </span>
            {`${i + 1}. ${name}`}
            {NOTE[mark] === '' || progress.note === undefined ? null : (
              <span className={cn('ms-auto text-meta', NOTE[mark])}>{progress.note}</span>
            )}
          </li>
        );
      })}
    </ol>
  </div>
);
