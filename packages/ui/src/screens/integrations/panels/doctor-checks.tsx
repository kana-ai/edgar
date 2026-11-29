import { CodeWell, type ShownState, StatusIcon } from '#ui/data-display/index';
import { cn } from '#ui/styling/index';
import { CodeText } from '#ui/screens/integrations/code-text';
import type { CheckState, DoctorCheck } from '#ui/screens/integrations/types';

/** The status mark of each check state. */
export const CHECK_MARK = {
  ok: 'succeeded',
  bad: 'failed',
  wait: 'waiting',
  run: 'running',
  queue: 'pending',
  stop: 'cancelled',
  skip: 'cancelled',
} as const satisfies Record<CheckState, ShownState>;

/** The dashed rule between two check rows. */
export const CHECK_RULE =
  'before:pointer-events-none before:absolute before:start-6.5 before:end-0 before:top-0 before:border-t before:border-dashed before:border-rule';

/** The same checks as `edgar doctor <name>`, each said once in its own words, with its time when it has one; a failing one shows its answer. */
export const DoctorChecks = ({
  command,
  checks,
}: {
  command: string;
  checks: readonly DoctorCheck[];
}) => (
  <section aria-label="Checks">
    <h3 className="m-0 mb-1 text-meta font-normal text-muted">
      Checks · same as <CodeText text={`\`${command}\``} />
    </h3>
    <ul className="m-0 list-none p-0">
      {checks.map((check, i) => (
        <li
          key={check.name}
          className={cn(
            'relative grid min-h-8.5 grid-cols-[16px_minmax(0,1fr)_auto] items-start gap-x-2.5 py-1.75 tabular-nums',
            i > 0 && CHECK_RULE,
          )}
        >
          <span aria-hidden="true" className="mt-0.5 inline-flex">
            <StatusIcon state={CHECK_MARK[check.state]} />
          </span>
          <div className="min-w-0">
            <p className="m-0 text-body text-ink">{check.name}</p>
            {check.output === undefined ? null : (
              <CodeWell label={`${check.name} output`} className="mt-2">
                {check.output.error === undefined ? null : (
                  <span className="block text-bad">{check.output.error}</span>
                )}
                {check.output.detail === undefined ? null : (
                  <span className="block text-muted">{check.output.detail}</span>
                )}
              </CodeWell>
            )}
          </div>
          {check.time === undefined ? null : (
            <span className="text-end text-meta leading-5 text-muted">{check.time}</span>
          )}
        </li>
      ))}
    </ul>
  </section>
);

/** "What to do: …" gets its lead in ink, as the boards write it. */
export const Note = ({ text, muted = false }: { text: string; muted?: boolean }) => {
  const lead = 'What to do:';
  return (
    <p className={cn('m-0 text-body', muted ? 'text-muted' : 'text-text')}>
      {text.startsWith(lead) ? (
        <>
          <b className="font-medium text-ink">{lead}</b>
          {text.slice(lead.length)}
        </>
      ) : (
        text
      )}
    </p>
  );
};
