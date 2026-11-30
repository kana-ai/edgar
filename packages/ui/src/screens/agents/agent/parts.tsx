import type { ReactNode } from 'react';
import { File01Icon, Icon, ZapIcon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { CodeWell, KindTile, RunHistory } from '#ui/data-display/index';
import { usePaged } from '#ui/navigation/index';
import type { CommandLine } from '#ui/screens/config-edit/index';
import type { AgentPage, MetaPart, Round, Skill } from '#ui/screens/agents/types';

/** "Instructions" over its block, with a note or link at the far end. */
export const Labeled = ({
  label,
  end,
  children,
  className,
}: {
  label: string;
  end?: ReactNode | undefined;
  children: ReactNode;
  className?: string | undefined;
}) => (
  <section className={className}>
    <div className="mb-2 flex items-center gap-2">
      <h2 className="m-0 text-meta font-normal text-muted">{label}</h2>
      {end === undefined ? null : (
        <span className="ms-auto flex items-center gap-1 text-meta text-muted">{end}</span>
      )}
    </div>
    {children}
  </section>
);

export const FileName = ({ name }: { name: string }) => (
  <>
    <Icon icon={File01Icon} size={14} className="size-3.5" />
    {name}
  </>
);

const TONE = { muted: 'text-muted', bad: 'text-bad' } as const satisfies Record<
  NonNullable<CommandLine['tone']>,
  string
>;

/** Markdown as written, headings dimmed. */
export const markdownLines = (text: string): readonly CommandLine[] =>
  text
    .split('\n')
    .map((line) =>
      line.trimStart().startsWith('#') ? { text: line, tone: 'muted' } : { text: line },
    );

/** Lines of a file or a command's output in a grey well. */
export const TextWell = ({ lines, label }: { lines: readonly CommandLine[]; label: string }) => (
  <CodeWell label={label} className="bg-wash">
    {lines.map((line, i) => (
      <span
        key={i}
        className={cn('block min-h-[18px]', line.tone === undefined ? '' : TONE[line.tone])}
      >
        {line.text}
      </span>
    ))}
  </CodeWell>
);

export const MetaLine = ({ parts }: { parts: readonly MetaPart[] }) => (
  <p className="m-0 text-meta text-muted">
    {parts.map((part, i) =>
      part.strong === true ? (
        <b key={i} className="font-medium text-text">
          {part.text}
        </b>
      ) : (
        <span key={i}>{part.text}</span>
      ),
    )}
  </p>
);

export const SkillList = ({ skills }: { skills: readonly Skill[] }) => (
  <ul aria-label="Skills" className="m-0 list-none p-0">
    {skills.map((skill, i) => (
      <li
        key={skill.name}
        className={cn(
          'relative grid grid-cols-[28px_minmax(0,1fr)_auto] items-start py-2',
          i > 0 &&
            'before:absolute before:start-7 before:end-0 before:top-0 before:border-t before:border-dashed before:border-rule',
        )}
      >
        <KindTile tone="stage" className="mt-px size-5.5 rounded-md">
          <Icon icon={ZapIcon} size={14} className="size-3" />
        </KindTile>
        <div className="min-w-0">
          <p className="m-0 font-mono text-meta text-ink">{skill.name}</p>
          <p className="m-0 text-meta text-muted">{skill.description}</p>
        </div>
        <span className="text-meta text-muted">{skill.used}</span>
      </li>
    ))}
  </ul>
);

/** The meta line, the agent's name and, when it has one, what it does. */
export const Intro = ({
  agent,
  description,
}: {
  agent: AgentPage;
  description?: string | undefined;
}) => (
  <div>
    <MetaLine parts={agent.meta} />
    <h1 className="m-0 mt-1 text-[22px] leading-7 font-medium text-ink">{agent.name}</h1>
    {description === undefined ? null : (
      <p className="m-0 mt-1.5 max-w-155 text-body text-text">{description}</p>
    )}
  </div>
);

export const Columns = ({ left, right }: { left: ReactNode; right: ReactNode }) => (
  <div className="grid grid-cols-[minmax(0,1fr)_340px] gap-8">
    <div className="flex min-w-0 flex-col gap-6">{left}</div>
    <div className="flex min-w-0 flex-col gap-6">{right}</div>
  </div>
);

/** Recent rounds or runs a page at a time, with the way into Runs. */
export const Rounds = ({
  label,
  rounds,
  onOpenRuns,
}: {
  label: string;
  rounds: readonly Round[];
  onOpenRuns: () => void;
}) => {
  const [shown, pager] = usePaged(rounds, 'runs', 'ps-0 pe-0', `Pages of ${label}`);
  return (
    <Labeled
      label={label}
      end={
        <button
          type="button"
          onClick={onOpenRuns}
          className="cursor-pointer rounded-[4px] border-0 bg-transparent p-0 text-meta text-muted outline-none hover-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
        >
          All in Runs
        </button>
      }
    >
      <RunHistory
        label={label}
        className="-mt-1.5"
        runs={shown.map((round) => ({
          key: round.key,
          id: round.ticket,
          href: round.href,
          state: round.state,
          title: round.title,
          costCents: round.costCents,
          detail: round.detail,
          approximate: round.approximate,
        }))}
      />
      {rounds.length === 0 ? null : pager}
    </Labeled>
  );
};
