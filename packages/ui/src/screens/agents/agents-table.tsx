import { Fragment, useState } from 'react';
import { CELL_RULE, formatCents, ROW_TARGET } from '#ui/data-display/index';
import { ArrowDown01Icon, Icon } from '#ui/icon/index';
import { usePaged } from '#ui/navigation/index';
import { useWidth } from '#ui/screens/frame/index';
import { cn } from '#ui/styling/index';
import { AgentTile } from './agent-tile';
import { agentsSummary, inGroup } from './agents-logic';
import type { AgentGroup, AgentRow } from './types';

const GROUPS = [
  ['standing', 'Standing', 'from .edgar/agents in the repository'],
  ['temporary', 'Temporary', 'made by a run for one task; ends with its run'],
  ['retired', 'Retired', 'kept 30 days for the record'],
] as const satisfies readonly (readonly [AgentGroup, string, string])[];

/** Below this Runs on, Success and Last run give way, so the role keeps its room. */
const NARROW_PX = 768;

/** Each column's name, its width when wide and when narrow (null: left out), and its alignment; Role takes the rest. */
const COLUMNS = [
  ['Agent', '226px', '180px', 'start'],
  ['Role', undefined, undefined, 'start'],
  ['Runs on', '162px', null, 'start'],
  ['Last 7 days', '104px', '88px', 'end'],
  ['Success', '88px', null, 'end'],
  ['Est. cost', '108px', '88px', 'end'],
  ['Last run', '80px', null, 'end'],
] as const satisfies readonly (readonly [
  string,
  string | undefined,
  string | null | undefined,
  'start' | 'end',
])[];

/** A column on screen: its name, its width and its alignment. */
type Shown = readonly [string, string | undefined, 'start' | 'end'];

const PAD = 'px-1.5 first:ps-2.5 last:pe-2.5';

const Row = ({
  agent,
  ruled,
  narrow,
  costs,
  onOpen,
}: {
  agent: AgentRow;
  ruled: boolean;
  narrow: boolean;
  costs: boolean;
  onOpen: (id: string) => void;
}) => (
  <tr
    className={cn(
      'relative h-8.5 hover-fine:hover:*:bg-hover',
      agent.group === 'retired' && 'text-muted',
    )}
  >
    <td className={cn('truncate rounded-s-control', ruled && CELL_RULE, PAD)}>
      <button
        type="button"
        data-row-target
        onClick={() => {
          onOpen(agent.id);
        }}
        className={cn(
          ROW_TARGET,
          'flex items-center gap-2.5 font-medium',
          agent.group === 'retired' ? 'text-muted' : 'text-ink',
        )}
      >
        <AgentTile icon={agent.icon} />
        <span className="truncate">{agent.name}</span>
      </button>
    </td>
    <td className={cn('truncate text-meta text-muted', ruled && CELL_RULE, PAD)}>{agent.role}</td>
    {narrow ? null : (
      <td className={cn('truncate text-meta text-muted', ruled && CELL_RULE, PAD)}>
        {agent.runsOn}
      </td>
    )}
    <td
      className={cn('text-end', narrow && !costs && 'rounded-e-control', ruled && CELL_RULE, PAD)}
    >
      {agent.runsThisWeek}
    </td>
    {narrow ? null : <td className={cn('text-end', ruled && CELL_RULE, PAD)}>{agent.success}</td>}
    {costs ? (
      <td className={cn('text-end', narrow && 'rounded-e-control', ruled && CELL_RULE, PAD)}>
        {agent.costCents === undefined ? null : formatCents(agent.costCents)}
      </td>
    ) : null}
    {narrow ? null : (
      <td
        className={cn('rounded-e-control text-end text-meta text-muted', ruled && CELL_RULE, PAD)}
      >
        {agent.lastRun}
      </td>
    )}
  </tr>
);

export type AgentsTableProps = {
  agents: readonly AgentRow[];
  onOpen: (id: string) => void;
};

/** Agents grouped as standing, temporary and retired; each group folds; the total matches Usage. */
export const AgentsTable = ({ agents, onOpen }: AgentsTableProps) => {
  const [folded, setFolded] = useState<ReadonlySet<AgentGroup>>(new Set());
  const [box, width] = useWidth();
  const narrow = width < NARROW_PX;
  const costs = agents.some((agent) => agent.costCents !== undefined);
  const columns = COLUMNS.flatMap(([label, wide, slim, align]): readonly Shown[] => {
    if (label === 'Est. cost' && !costs) return [];
    if (!narrow) return [[label, wide, align]];
    return slim === null ? [] : [[label, slim, align]];
  });
  const ordered = GROUPS.flatMap(([group]) => inGroup(agents, group));
  const [page, pager] = usePaged(ordered, ordered.length === 1 ? 'agent' : 'agents', 'ps-5 pe-3');
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={box} className="min-h-0 flex-1 overflow-y-auto px-2.5 pt-1">
        <table
          aria-label="Agents"
          className="w-full table-fixed border-collapse text-body text-ink tabular-nums"
        >
          <thead>
            <tr className="h-7">
              {columns.map(([label, width, align]) => (
                <th
                  key={label}
                  scope="col"
                  style={width === undefined ? undefined : { width }}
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
          {GROUPS.map(([group, label, note]) => {
            const rows = inGroup(page, group);
            const all = inGroup(agents, group).length;
            if (rows.length === 0) return null;
            const open = !folded.has(group);
            return (
              <Fragment key={group}>
                <tbody>
                  <tr className="h-9">
                    <th
                      scope="rowgroup"
                      colSpan={columns.length}
                      className="px-1.5 text-start font-normal"
                    >
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          aria-expanded={open}
                          aria-label={`${label} ${all}`}
                          onClick={() => {
                            const next = new Set(folded);
                            if (open) next.add(group);
                            else next.delete(group);
                            setFolded(next);
                          }}
                          className="flex cursor-pointer items-center gap-1.5 rounded-[4px] border-0 bg-transparent p-0 text-body font-medium text-ink outline-none focus-visible:ring-2 focus-visible:ring-focus"
                        >
                          <Icon
                            icon={ArrowDown01Icon}
                            size={14}
                            className={cn(
                              'text-muted transition-transform duration-140',
                              !open && '-rotate-90',
                            )}
                          />
                          {label} <span className="text-meta font-normal text-muted">{all}</span>
                        </button>
                        {narrow ? null : (
                          <span className="ms-auto truncate text-meta text-muted">{note}</span>
                        )}
                      </div>
                    </th>
                  </tr>
                </tbody>
                {open ? (
                  <tbody>
                    {rows.map((agent, i) => (
                      <Row
                        key={agent.id}
                        agent={agent}
                        ruled={i > 0}
                        narrow={narrow}
                        costs={costs}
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
      <p className="m-0 shrink-0 px-5 pb-3 text-meta text-muted">{agentsSummary(agents)}</p>
    </div>
  );
};
