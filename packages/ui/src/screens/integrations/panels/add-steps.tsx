import type { ReactNode } from 'react';
import { Button } from '#ui/button/index';
import { CodeWell, DiffBody } from '#ui/data-display/index';
import { Copy01Icon, Icon, RefreshIcon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { CodeText } from '#ui/screens/integrations/code-text';
import type { AddCheck, AddChoice } from '#ui/screens/integrations/types';
import { DoctorChecks, Note } from './doctor-checks';

/** The commands Upgrades in the docs names for a restart: the worker first, then the API. */
export const RESTART = 'sudo systemctl restart edgar-work\nsudo systemctl restart edgar-serve';

const ROW_RULE =
  'before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:border-t before:border-dashed before:border-rule';

/** A quiet text button that copies one thing. */
const CopyButton = ({ label, onCopy }: { label: string; onCopy: () => void }) => (
  <button
    type="button"
    onClick={onCopy}
    className="inline-flex cursor-pointer items-center gap-1 rounded-[4px] border-0 bg-transparent p-0 text-meta text-muted outline-none hover-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
  >
    <Icon icon={Copy01Icon} size={14} className="size-3" />
    {label}
  </button>
);

/** One numbered step with its heading, and copy buttons at the heading's end. */
const Step = ({
  title,
  end,
  children,
}: {
  title: string;
  end?: ReactNode;
  children: ReactNode;
}) => (
  <section aria-label={title} className="flex flex-col gap-2">
    <div className="flex items-center justify-between gap-3">
      <h3 className="m-0 text-body font-medium text-ink">{title}</h3>
      {end === undefined ? null : <div className="flex gap-3">{end}</div>}
    </div>
    {children}
  </section>
);

/** The diff against the workspace's edgar.config.ts, or the two lines alone when the page cannot read it. */
const Change = ({ choice }: { choice: AddChoice }) => {
  if (choice.diff === undefined) {
    return (
      <>
        <Note text="The page cannot read edgar.config.ts here, so these are the two lines to add: the import at the top, the call in extensions." />
        <CodeWell label="Lines to add">{`${choice.importLine}\n\n${choice.call},`}</CodeWell>
      </>
    );
  }
  if (choice.diff.added === 0) {
    return <Note text="edgar.config.ts already has it. Restart edgard to mount it." />;
  }
  return (
    <figure className="m-0 overflow-hidden rounded-[10px] bg-panel font-mono text-meta inset-ring inset-ring-line">
      <figcaption className="flex h-8 items-center justify-between px-2.5 text-ink">
        edgar.config.ts
        <span>
          <span className="text-add">+{choice.diff.added}</span>{' '}
          <span className="text-del">−0</span>
        </span>
      </figcaption>
      <DiffBody lines={choice.diff.lines} />
    </figure>
  );
};

/** Step 1: the import and the call to add, each with its own copy button. */
export const ChangeStep = ({
  choice,
  onCopy,
}: {
  choice: AddChoice;
  onCopy: (text: string) => void;
}) => (
  <Step
    title="1. Add it to edgar.config.ts"
    end={
      <>
        <CopyButton
          label="Copy import"
          onCopy={() => {
            onCopy(choice.importLine);
          }}
        />
        <CopyButton
          label="Copy call"
          onCopy={() => {
            onCopy(`${choice.call},`);
          }}
        />
      </>
    }
  >
    <Change choice={choice} />
    {choice.optionsRequired ? (
      <Note
        muted
        text={`${choice.call} needs options. The ${choice.id} guide in the docs lists them.`}
      />
    ) : null}
  </Step>
);

const SAID = { set: 'Set', unset: 'Not set', unknown: 'Not checked yet' } as const;

/** Step 2: the variables it reads, by name, and whether each is set when a check said. */
export const VariablesStep = ({ choice }: { choice: AddChoice }) => (
  <Step title="2. Set its variables on the server">
    {choice.variables.length === 0 ? (
      <Note muted text="It reads no variables." />
    ) : (
      <ul className="m-0 list-none p-0">
        {choice.variables.map((variable, i) => (
          <li
            key={variable.name}
            className={cn('relative flex h-8 items-center justify-between', i > 0 && ROW_RULE)}
          >
            <span className="font-mono text-meta text-ink">{variable.name}</span>
            <span className="text-meta text-muted">
              {SAID[variable.set === undefined ? 'unknown' : variable.set ? 'set' : 'unset']}
            </span>
          </li>
        ))}
      </ul>
    )}
    <Note
      muted
      text={`Names only: values stay in the server's environment.${choice.hosts.length === 0 ? '' : ` It may reach ${choice.hosts.join(', ')}.`}`}
    />
  </Step>
);

/** Step 3: restart edgard, with the commands the docs name. */
export const RestartStep = ({ onCopy }: { onCopy: (text: string) => void }) => (
  <Step
    title="3. Restart edgard"
    end={
      <CopyButton
        label="Copy"
        onCopy={() => {
          onCopy(RESTART);
        }}
      />
    }
  >
    <Note
      muted
      text="edgard reads edgar.config.ts when it starts. With the systemd units from Self-hosting, restart the worker first, then the API:"
    />
    <CodeWell label="Restart commands">{RESTART}</CodeWell>
  </Step>
);

/** Step 4: run the doctor again and say whether the picked extension is mounted now. */
export const CheckStep = ({
  choice,
  check,
  onCheck,
}: {
  choice: AddChoice;
  check: AddCheck | undefined;
  onCheck: () => void;
}) => (
  <Step
    title="4. Check"
    end={
      <Button
        busy={check?.kind === 'checking'}
        className="min-w-20"
        startIcon={<Icon icon={RefreshIcon} size={14} />}
        onClick={onCheck}
      >
        Check
      </Button>
    }
  >
    {check?.kind === 'mounted' ? (
      <DoctorChecks command="edgar doctor" checks={check.checks} />
    ) : null}
    {check?.kind === 'missing' ? (
      <Note
        text={`What to do: ${choice.id} is not mounted yet. edgard still runs the edgar.config.ts it started with, so save the file and restart it.`}
      />
    ) : null}
    {check === undefined ? (
      <p className="m-0 text-body text-muted">
        <CodeText text="Runs the same checks as `edgar doctor` and looks for the new mount." />
      </p>
    ) : null}
  </Step>
);
