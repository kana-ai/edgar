import { Button } from '#ui/button/index';
import { Figure } from '#ui/screens/figures/index';
import { cn } from '#ui/styling/index';
import { CodeText } from './code-text';
import type { SetupStep } from './types';

export type SetupStepsProps = {
  steps: readonly SetupStep[];
  onStep: (id: string) => void;
};

/** The page's empty state: four steps, each with its edgar command; doctor runs after each. */
export const SetupSteps = ({ steps, onStep }: SetupStepsProps) => (
  <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pt-10 pb-6 text-center">
    <div className="w-50 [&_svg]:h-auto [&_svg]:w-full">
      <Figure name="plug" label="A plug next to its socket" />
    </div>
    <h2 className="m-0 mt-3 text-section font-medium text-ink">
      Connect EDGAR to your team’s tools
    </h2>
    <p className="m-0 mt-1 max-w-115 text-body text-muted text-balance">
      <CodeText text="Each step adds a line to `edgar.config.ts` and runs `edgar doctor`. Start with the tracker and one repository; the rest can wait." />
    </p>
    <ol className="m-0 mt-7 flex w-150 max-w-full list-none flex-col gap-0.5 p-0 text-start">
      {steps.map((step, i) => (
        <li
          key={step.id}
          className={cn(
            'relative grid grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-x-3.5 p-3',
            i > 0 &&
              'before:pointer-events-none before:absolute before:start-11.5 before:end-3 before:top-0 before:border-t before:border-dashed before:border-rule',
          )}
        >
          <span className="inline-flex size-5 items-center justify-center rounded-chip text-[11px] leading-none font-medium text-muted inset-ring inset-ring-line">
            {i + 1}
          </span>
          <div className="min-w-0">
            <h3 className="m-0 text-body font-medium text-ink">
              {step.title}
              {step.optional === true ? (
                <span className="font-normal text-muted"> · optional</span>
              ) : null}
            </h3>
            <p className="m-0 text-meta text-muted">{step.help}</p>
            <code className="mt-1 inline-block rounded-[5px] bg-well px-1.5 py-px font-mono text-[11.5px] text-ink">
              {step.cli}
            </code>
          </div>
          <Button
            variant={step.primary ? 'primary' : 'secondary'}
            onClick={() => {
              onStep(step.id);
            }}
          >
            {step.action}
          </Button>
        </li>
      ))}
    </ol>
  </div>
);
