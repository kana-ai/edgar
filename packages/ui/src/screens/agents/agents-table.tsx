import { Fragment, useState } from 'react';
import { CELL_RULE, formatCents, ROW_TARGET } from '#ui/data-display/index';
import { ArrowDown01Icon, Icon } from '#ui/icon/index';
import { usePaged } from '#ui/navigation/index';
import { useWidth } from '#ui/screens/frame/index';
import { cn } from '#ui/styling/index';
import { AgentTile } from './agent-tile';
import { inGroup, successOf } from './agents-logic';
import type { AgentGroup, AgentRow, AgentWeek } from './types';

const GROUPS = [
  ['standing', 'Standing'],
  ['temporary', 'Temporary'],
  ['retired', 'Retired'],
] as const satisfies readonly (readonly [AgentGroup, string])[];

/** Below this the week's bar, Success and Last run give way, so the role keeps its room. */
const NARROW_PX = 768;

/** The bar of the busiest agent is this wide; the others are drawn to its scale. */
const BAR_PX = 96;

/** Each column's name, its width when wide and when narrow (null: left out), and its alignment; Agent takes the rest. */
const COLUMNS = [
  ['Agent', undefined, undefined, 'start'],
  ['Last 7 days', '156px', '64px', 'start'],
  ['Success', '76px', null, 'end'],
  ['Est. cost', '100px', '84px', 'end'],
  ['Last run', '88px', null, 'end'],
] as const satisfies readonly (readonly [
  string,
  string | undefined,
  string | null | undefined,
  'start' | 'end',
])[];

/** A column on screen: its name, its width and its alignment. */
type Shown = readonly [string, string | undefined, 'start' | 'end'];

const PAD = 'px-1.5 first:ps-2.5 last:pe-2.5';

/**
 * The words a screen reader hears for the week's bar.
 * @param week The agent's last seven days.
 * @returns "22 completed, 5 failed, 1 still working".
 */
const weekWords = (week: AgentWeek): string =>
  [
    `${week.completed} completed`,
    `${week.finished - week.completed} failed`,
    `${week.sessions - week.finished} still working`,
  ].join(', ');

/**
 * The week as one bar: its length is the sessions against the busiest agent's, split into completed, failed and still working.
 * @param props The agent's week and the busiest agent's sessions.
 * @returns The bar, or nothing for an idle week.
 */
const WeekBar = ({ week, busiest }: { week: AgentWeek; busiest: number }) => {
  if (week.sessions === 0 || busiest === 0) return null;
  const parts = [
    [week.completed, 'bg-muted'],
    [week.finished - week.completed, 'bg-bad'],
    [week.sessions - week.finished, 'bg-run'],
  ] as const;
  return (
    <span
      aria-hidden="true"
      className="flex h-1.5 min-w-1 gap-px overflow-hidden rounded-[2px]"
      style={{ width: `${Math.max(4, Math.round((week.sessions / busiest) * BAR_PX))}px` }}
    >
      {parts.map(([count, tone]) =>
        count === 0 ? null : <span key={tone} className={tone} style={{ flexGrow: count }} />,
      )}
    </span>
  );
};

/**
 * Success in the ink, amber under 90% and red under 70%, a dash before any session ended.
 * @param props The agent's week.
 * @returns The share.
 */
const Success = ({ week }: { week: AgentWeek }) => {
  const share = successOf(week);
  if (share === null) return <span className="text-faint">—</span>;
  return (
    <span className={cn(share < 70 ? 'text-bad' : share < 90 ? 'text-wait' : undefined)}>
      {share}%
    </span>
  );
};

/**
 * The row's button: the agent's tile, its name with what it runs on (only the model when narrow), and what it does under them.
 * @param props The agent, whether it reads quieter (idle or retired), whether the table is narrow, and the open handler.
 * @returns The button that opens the agent.
 */
const AgentButton = ({
  agent,
  quiet,
  narrow,
  onOpen,
}: {
  agent: AgentRow;
  quiet: boolean;
  narrow: boolean;
  onOpen: (id: string) => void;
}) => (
  <button
    type="button"
    data-row-target
    onClick={() => {
      onOpen(agent.id);
    }}
    className={cn(ROW_TARGET, 'flex items-center gap-2.5')}
  >
    <AgentTile icon={agent.icon} className="size-6 [&_svg]:size-3.5" />
    <span className="flex min-w-0 flex-col">
      <span className="flex min-w-0 items-baseline gap-2">
        <span className={cn('min-w-12 truncate font-medium', quiet ? 'text-muted' : 'text-ink')}>
          {agent.name}
        </span>
        <span className="min-w-0 shrink-[2] truncate font-mono text-[11px] text-muted">
          {narrow ? agent.model : `${agent.runtime} · ${agent.model}`}
        </span>
      </span>
      <span className="truncate text-meta text-muted">{agent.role}</span>
    </span>
  </button>
);

type RowProps = {
  agent: AgentRow;
  ruled: boolean;
  narrow: boolean;
  costs: boolean;
  busiest: number;
  onOpen: (id: string) => void;
};

const Row = ({ agent, ruled, narrow, costs, busiest, onOpen }: RowProps) => {
  const quiet = agent.group === 'retired' || agent.week.sessions === 0;
  const cell = cn(ruled && CELL_RULE, PAD);
  return (
    <tr className="relative h-13 hover-fine:hover:*:bg-hover">
      <td className={cn('rounded-s-control', cell)}>
        <AgentButton agent={agent} quiet={quiet} narrow={narrow} onOpen={onOpen} />
      </td>
      <td className={cell}>
        <span className="flex items-center gap-2.5">
          <span className={cn('w-6 shrink-0 text-end', quiet && 'text-faint')}>
            {agent.week.sessions}
          </span>
          {narrow ? null : <WeekBar week={agent.week} busiest={busiest} />}
          <span className="sr-only">{weekWords(agent.week)}</span>
        </span>
      </td>
      {narrow ? null : (
        <td className={cn('text-end', cell)}>
          <Success week={agent.week} />
        </td>
      )}
      {costs ? (
        <td className={cn('text-end', narrow && 'rounded-e-control', cell)}>
          {agent.costCents === undefined ? null : formatCents(agent.costCents)}
        </td>
      ) : null}
      {narrow ? null : (
        <td className={cn('rounded-e-control text-end text-meta text-muted', cell)}>
          {agent.lastRun}
        </td>
      )}
    </tr>
  );
};

/**
 * A group's label row, shown only when the list holds more than one group; it folds the group.
 * @param props The group's label, its count, whether it is open, the toggle and the columns it spans.
 * @returns The label row.
 */
const GroupHead = ({
  label,
  count,
  open,
  span,
  onToggle,
}: {
  label: string;
  count: number;
  open: boolean;
  span: number;
  onToggle: () => void;
}) => (
  <tbody>
    <tr className="h-8">
      <th scope="rowgroup" colSpan={span} className="px-2.5 text-start font-normal">
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${label} ${count}`}
          onClick={onToggle}
          className="flex cursor-pointer items-center gap-1.5 rounded-[4px] border-0 bg-transparent p-0 text-label font-medium tracking-[0.5px] text-muted uppercase outline-none hover-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
        >
          <Icon
            icon={ArrowDown01Icon}
            size={14}
            className={cn('size-3 transition-transform duration-140', !open && '-rotate-90')}
          />
          {label} <span className="tabular-nums">{count}</span>
        </button>
      </th>
    </tr>
  </tbody>
);

export type AgentsTableProps = {
  agents: readonly AgentRow[];
  /** The most sessions any agent ran this week, filtered out or not, so the bars keep one scale while you filter. */
  busiest: number;
  onOpen: (id: string) => void;
};

/** Agents as a roster: who they are and what they do, then their week drawn and written; grouped when more than one kind is listed; paged. */
export const AgentsTable = ({ agents, busiest, onOpen }: AgentsTableProps) => {
  const [folded, setFolded] = useState<ReadonlySet<AgentGroup>>(new Set());
  const [box, width] = useWidth();
  const narrow = width < NARROW_PX;
  const costs = agents.some((agent) => agent.costCents !== undefined);
  const columns = COLUMNS.flatMap(([label, wide, slim, align]): readonly Shown[] => {
    if (label === 'Est. cost' && !costs) return [];
    if (!narrow) return [[label, wide, align]];
    return slim === null ? [] : [[label, slim, align]];
  });
  const grouped = GROUPS.filter(([group]) => inGroup(agents, group).length > 0).length > 1;
  const ordered = GROUPS.flatMap(([group]) => inGroup(agents, group));
  const [page, pager] = usePaged(ordered, ordered.length === 1 ? 'agent' : 'agents', 'ps-5 pe-3');
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={box} className="min-h-0 flex-1 overflow-y-auto px-2.5">
        <table
          aria-label="Agents"
          className="w-full table-fixed border-collapse text-body text-ink tabular-nums"
        >
          <thead className="sticky top-0 z-1 bg-panel">
            <tr className="h-7">
              {columns.map(([label, size, align]) => (
                <th
                  key={label}
                  scope="col"
                  style={size === undefined ? undefined : { width: size }}
                  className={cn(
                    'text-label font-medium tracking-[0.5px] whitespace-nowrap text-muted uppercase',
                    PAD,
                    align === 'end' ? 'text-end' : 'text-start',
                  )}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          {GROUPS.map(([group, label]) => {
            const rows = inGroup(page, group);
            if (rows.length === 0) return null;
            const open = !grouped || !folded.has(group);
            return (
              <Fragment key={group}>
                {grouped ? (
                  <GroupHead
                    label={label}
                    count={inGroup(agents, group).length}
                    open={open}
                    span={columns.length}
                    onToggle={() => {
                      const next = new Set(folded);
                      if (open) next.add(group);
                      else next.delete(group);
                      setFolded(next);
                    }}
                  />
                ) : null}
                {open ? (
                  <tbody>
                    {rows.map((agent, i) => (
                      <Row
                        key={agent.id}
                        agent={agent}
                        ruled={i > 0}
                        narrow={narrow}
                        costs={costs}
                        busiest={busiest}
                        onOpen={onOpen}
                      />
                    ))}
                  </tbody>
                ) : null}
              </Fragment>
            );
          })}
        </table>
      </div>
      {pager}
    </div>
  );
};
