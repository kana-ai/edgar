import { useState } from 'react';
import { Button } from '#ui/button/index';
import { LoadMore, StatusIcon } from '#ui/data-display/index';
import { CodeText } from '#ui/screens/integrations/code-text';
import { CHECK_MARK, CHECK_RULE } from '#ui/screens/integrations/panels/doctor-checks';
import type { CheckState, DoctorCheck } from '#ui/screens/integrations/types';
import { cn } from '#ui/styling/index';

/** One doctor check with every line it reported, under its worst state. */
export type CheckGroup = {
  readonly label: string;
  readonly state: CheckState;
  readonly lines: readonly DoctorCheck[];
};

const PAGE = 10;

const WORST: readonly CheckState[] = ['bad', 'wait', 'run', 'queue', 'ok', 'stop', 'skip'];

const COUNTED = [
  { state: 'bad', word: 'failed' },
  { state: 'wait', word: 'to look at' },
  { state: 'ok', word: 'passed' },
  { state: 'skip', word: 'skipped' },
] as const satisfies readonly { state: CheckState; word: string }[];

/**
 * Gathers the doctor's lines into one group per check, in the order each check first appears.
 * @param checks The lines, each with the check it belongs to.
 * @returns The groups, each with its worst state.
 */
export function groupChecks(checks: readonly DoctorCheck[]): readonly CheckGroup[] {
  const byName = new Map<string, DoctorCheck[]>();
  for (const check of checks) {
    const name = check.group ?? check.name;
    byName.set(name, [...(byName.get(name) ?? []), check]);
  }
  return [...byName].map(([name, lines]) => ({
    label: name.charAt(0).toUpperCase() + name.slice(1),
    state: WORST.find((state) => lines.some((line) => line.state === state)) ?? 'skip',
    lines,
  }));
}

/**
 * Counts a group's lines by state, worst first, such as "12 to look at · 1 passed".
 * @param lines The group's lines.
 * @returns The counts, joined.
 */
export function countLines(lines: readonly DoctorCheck[]): string {
  return COUNTED.map(({ state, word }) => ({
    count: lines.filter((line) => line.state === state).length,
    word,
  }))
    .filter(({ count }) => count > 0)
    .map(({ count, word }) => `${count} ${word}`)
    .join(' · ');
}

const Line = ({ line, mark }: { line: DoctorCheck; mark: boolean }) => (
  <li className="flex items-start gap-2 py-1">
    {mark ? (
      <span className="mt-0.5 inline-flex">
        <StatusIcon state={CHECK_MARK[line.state]} />
      </span>
    ) : null}
    <div className="min-w-0">
      <p className="m-0 text-meta text-text">{line.name}</p>
      {line.output?.error === undefined ? null : (
        <p className="m-0 text-meta text-muted">
          <CodeText text={line.output.error} />
        </p>
      )}
    </div>
  </li>
);

const Group = ({ group, first }: { group: CheckGroup; first: boolean }) => {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const only = group.lines.length === 1 ? group.lines[0] : undefined;
  const said = only !== undefined && only.name !== group.label;
  return (
    <li
      className={cn(
        'relative grid min-h-8.5 grid-cols-[16px_minmax(0,1fr)_auto] items-start gap-x-2.5 py-1.75',
        !first && CHECK_RULE,
      )}
    >
      <span className="mt-0.5 inline-flex">
        <StatusIcon state={CHECK_MARK[group.state]} />
      </span>
      <div className="min-w-0">
        <p className="m-0 text-body text-ink">{group.label}</p>
        {only === undefined ? (
          <p className="m-0 text-meta text-muted tabular-nums">{countLines(group.lines)}</p>
        ) : said || only.output !== undefined ? (
          <ul className="m-0 list-none p-0">
            <Line line={only} mark={false} />
          </ul>
        ) : null}
        {open && only === undefined ? (
          <>
            <ul className="m-0 mt-1 list-none p-0">
              {group.lines.slice(0, shown).map((line) => (
                <Line key={line.name} line={line} mark />
              ))}
            </ul>
            {shown < group.lines.length ? (
              <LoadMore
                note={`${shown} of ${group.lines.length}`}
                onLoad={() => {
                  setShown(shown + PAGE);
                }}
              />
            ) : null}
          </>
        ) : null}
      </div>
      {only === undefined ? (
        <Button
          variant="quiet"
          aria-expanded={open}
          aria-label={`${open ? 'Hide' : `Show ${group.lines.length}`}, ${group.label}`}
          onClick={() => {
            setOpen(!open);
          }}
        >
          {open ? 'Hide' : `Show ${group.lines.length}`}
        </Button>
      ) : null}
    </li>
  );
};

/** The doctor's checks, one row per check with its worst state; a check with several lines counts them and lists them on Show, ten at a time. */
export const CheckGroups = ({ checks }: { checks: readonly DoctorCheck[] }) => (
  <section aria-label="Checks">
    <h3 className="m-0 mb-1 text-meta font-normal text-muted">
      Checks · same as <CodeText text="`edgar doctor`" />
    </h3>
    <ul className="m-0 list-none p-0">
      {groupChecks(checks).map((group, i) => (
        <Group key={group.label} group={group} first={i === 0} />
      ))}
    </ul>
  </section>
);
