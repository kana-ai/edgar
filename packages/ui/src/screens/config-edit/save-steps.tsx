import { Cancel01Icon, Icon, Tick02Icon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import type { SaveStep, SaveMark } from './types';

const LOOK = {
  todo: { mark: 'border-[1.5px] border-faint opacity-60', note: 'text-muted', said: 'To do' },
  go: {
    mark: 'border-[1.5px] border-run border-e-transparent motion-safe:animate-spin',
    note: 'text-run',
    said: 'Running',
  },
  done: { mark: 'bg-run text-on-run', note: 'text-muted', said: 'Done' },
  fail: { mark: 'bg-bad text-on-bad', note: 'text-bad', said: 'Failed' },
  skip: { mark: 'border-[1.5px] border-dashed border-faint', note: 'text-muted', said: 'Not run' },
} as const satisfies Record<SaveMark, { mark: string; note: string; said: string }>;

export type SaveStepsProps = {
  /** "When you save", "Saving" or "Saved". */
  heading: string;
  steps: readonly SaveStep[];
};

/** What a save does, in order, in a grey well: done ones ticked, the running one ringed. */
export const SaveSteps = ({ heading, steps }: SaveStepsProps) => (
  <div>
    <h3 className="m-0 mb-1.5 text-meta font-medium text-muted">{heading}</h3>
    <ol className="m-0 flex list-none flex-col rounded-[10px] bg-wash p-1">
      {steps.map((step) => {
        const look = LOOK[step.mark];
        const strong = step.mark === 'go' || step.mark === 'fail';
        return (
          <li
            key={step.label}
            aria-current={step.mark === 'go' ? 'step' : undefined}
            className={cn(
              'flex h-7 items-center gap-2.5 px-2 text-body',
              strong ? 'text-ink' : 'text-muted',
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'inline-flex size-[15px] shrink-0 items-center justify-center rounded-full',
                look.mark,
              )}
            >
              {step.mark === 'done' ? (
                <Icon icon={Tick02Icon} size={14} className="size-2.5" />
              ) : null}
              {step.mark === 'fail' ? (
                <Icon icon={Cancel01Icon} size={14} className="size-2.5" />
              ) : null}
            </span>
            <span className="sr-only">{`${look.said}: `}</span>
            <span className="min-w-0 flex-1 truncate">{step.label}</span>
            {step.note === undefined ? null : (
              <span className={cn('shrink-0 text-meta', look.note)}>{step.note}</span>
            )}
          </li>
        );
      })}
    </ol>
  </div>
);
