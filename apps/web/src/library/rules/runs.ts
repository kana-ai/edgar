import type { InputOf, OutputOf, RunListItem, RunOutcome, RunState } from '@edgar/contracts';
import { formatCents, type RunListItem as ListRow, type ShownState } from '@edgar/ui/data-display';
import type {
  ActiveFilters,
  FilterChoice,
  FilterChoices,
  HistoryPanelProps,
  HomeData,
  RunRow,
  RunsData,
  RunsTab,
} from '@edgar/ui/screens';
import type { RunsAddress, RunsFilters } from './address';
import { clockOf, startedOf } from './format';

/** What each Runs tab filters the list by: Running and Waiting match Home's groups of the same name, Queued and Failed an engine state, All nothing. */
export const queryOfTab = {
  all: {},
  queued: { state: 'pending' },
  running: { phase: 'running' },
  waiting: { phase: 'waiting' },
  failed: { state: 'failed' },
} as const satisfies Record<RunsTab, Pick<InputOf<'runsList'>, 'state' | 'phase'>>;

/** A Stage filter value: one of Home's groups. */
export type RunStage = NonNullable<InputOf<'runsList'>['phase']>;

/** The stages the Stage filter offers, in order. */
export const stageKeys: readonly RunStage[] = ['waiting', 'running', 'queued', 'finished'];

/** The words each stage shows. */
const stageLabels = {
  waiting: 'Waiting on a person',
  running: 'Running',
  queued: 'Queued',
  finished: 'Finished',
} as const satisfies Record<RunStage, string>;

/** A When filter value: how far back runs were created. */
export type RunWindow = '24h' | '7d' | '30d';

/** The windows the When filter offers, in order. */
export const windowKeys: readonly RunWindow[] = ['24h', '7d', '30d'];

/** The words each window shows and the hours it reaches back. */
const windows = {
  '24h': { label: 'Last 24 hours', hours: 24 },
  '7d': { label: 'Last 7 days', hours: 24 * 7 },
  '30d': { label: 'Last 30 days', hours: 24 * 30 },
} as const satisfies Record<RunWindow, { readonly label: string; readonly hours: number }>;

/**
 * Builds the run list query for one Runs address: the tab's own filter, then the filters set, then the page by its number and size.
 * @param address The tab, ticket, filters and page.
 * @param now The moment the page is drawn, which the time window counts back from.
 * @returns The query, or null when the tab and the Stage filter ask for different groups, so no run can match.
 */
export function queryOf(address: RunsAddress, now: Date): InputOf<'runsList'> | null {
  const tab: Pick<InputOf<'runsList'>, 'state' | 'phase'> = queryOfTab[address.tab];
  if (address.stage !== undefined && tab.phase !== undefined && tab.phase !== address.stage) {
    return null;
  }
  const since =
    address.when === undefined
      ? undefined
      : now.getTime() - windows[address.when].hours * 3_600_000;
  return {
    ...tab,
    phase: tab.phase ?? address.stage,
    startedBy: address.startedBy,
    project: address.project,
    repository: address.repository,
    since: since === undefined ? undefined : new Date(since).toISOString(),
    ticket: address.ticket === '' ? undefined : address.ticket,
    offset: (address.page - 1) * address.size,
    limit: address.size,
  };
}

/**
 * Says what each set filter shows in its chip.
 * @param filters The filters from the address.
 * @returns The words of each set filter; an unset one is absent.
 */
export function labelsOf(filters: RunsFilters): ActiveFilters {
  const { project, startedBy, stage, repository, when } = filters;
  return {
    ...(project === undefined ? {} : { project }),
    ...(startedBy === undefined ? {} : { startedBy: startedBy === 'me' ? 'Me' : startedBy }),
    ...(stage === undefined ? {} : { stage: stageLabels[stage] }),
    ...(repository === undefined ? {} : { repository }),
    ...(when === undefined ? {} : { when: windows[when].label }),
  };
}

/**
 * Reads the repository a forge ticket names, such as `acme/web` in `acme/web#12`.
 * @param ticket The ticket.
 * @returns The repository, or undefined for a ticket from elsewhere.
 */
function repositoryOf(ticket: string): string | undefined {
  return /^([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100})#\d+$/.exec(ticket)?.[1];
}

/**
 * Lists what each filter's picker offers; a value set in the address is always offered.
 * shortcut: repositories come from the forge tickets of the runs on this page; list a project's repositories once the API sends them.
 * @param page The page edgard sent, or undefined when none was read.
 * @param members The emails of the members the person can see.
 * @param filters The filters from the address.
 * @returns The choices of each filter.
 */
export function choicesOf(
  page: OutputOf<'runsList'> | undefined,
  members: readonly string[],
  filters: RunsFilters,
): FilterChoices {
  const plain = (values: Iterable<string | undefined>, kept: string | undefined): FilterChoice[] =>
    [...new Set([...values, kept])]
      .filter((value) => value !== undefined)
      .map((value) => ({ value, label: value }));
  return {
    project: plain(page?.projects ?? [], filters.project),
    startedBy: [
      { value: 'me', label: 'Me' },
      ...plain(members, filters.startedBy === 'me' ? undefined : filters.startedBy),
    ],
    stage: stageKeys.map((stage) => ({ value: stage, label: stageLabels[stage] })),
    repository: plain(page?.runs.map((run) => repositoryOf(run.ticket)) ?? [], filters.repository),
    when: windowKeys.map((window) => ({ value: window, label: windows[window].label })),
  };
}

/** The first page of each of Home's open groups, as edgard sends them. */
export type HomeGroups = {
  readonly waiting: OutputOf<'runsList'>;
  readonly running: OutputOf<'runsList'>;
  readonly queued: OutputOf<'runsList'>;
  readonly finished: OutputOf<'runsList'>;
};

/**
 * Reads a Runs tab from the address; anything else is All.
 * @param value The `tab` query value.
 * @returns The tab.
 */
export function tabOf(value: string | undefined): RunsTab {
  const tabs: readonly RunsTab[] = ['all', 'queued', 'running', 'waiting', 'failed'];
  return tabs.find((tab) => tab === value) ?? 'all';
}

/**
 * Maps one run list row to a Home row.
 * @param item The row as edgard sends it.
 * @returns The Home row, with a chip when the run needs a person.
 */
export function listItemOf(item: RunListItem): ListRow {
  return {
    key: item.runId,
    state: item.state,
    ticket: ticketOf(item).label,
    ticketHref: ticketOf(item).href,
    title: item.title,
    detail: item.detail,
    chip:
      item.needs === null
        ? undefined
        : { state: 'waiting', label: item.needs === 'question' ? 'Question' : 'Approval' },
    who: item.who,
    stage: item.stage,
    costCents: item.costCents,
    elapsedSeconds: item.elapsedSeconds,
  };
}

/**
 * Maps the first page of each group to Home, the runs that finished today included; the queue counts every queued run, and a group with a next page links to all of them.
 * @param groups The first page of each group.
 * @param spent What the Finished group says today cost, empty for none.
 * @returns Home's groups, and which of them hold more runs than they show.
 */
export function homeOf(groups: HomeGroups, spent: string): HomeData {
  const { waiting, running, queued, finished } = groups;
  return {
    waiting: waiting.runs.map(listItemOf),
    running: running.runs.map(listItemOf),
    queued: {
      items: queued.runs.map(listItemOf),
      note: queued.total === 0 ? '' : `${queued.total} queued`,
    },
    finished: { items: finished.runs.map(listItemOf), cost: spent },
    more: {
      waiting: waiting.nextCursor !== null,
      running: running.nextCursor !== null,
      queued: queued.nextCursor !== null,
      finished: finished.nextCursor !== null,
    },
  };
}

/**
 * Says where a run is among its stages.
 * @param stage The current stage and the stage count.
 * @returns "No stages yet", "Not started" or "Stage 2 of 4".
 */
function stageWords(stage: RunListItem['stage']): string {
  if (stage.total === 0) return 'No stages yet';
  return stage.current === 0 ? 'Not started' : `Stage ${stage.current} of ${stage.total}`;
}

/** What a run started by a feed or a schedule shows in Started by and, when it has no card, in Ticket, by the source its trigger key names. */
const sources = new Map([
  ['github', 'GitHub issue'],
  ['linear', 'Linear issue'],
  ['slack', 'Slack message'],
  ['revise', 'Issue comment'],
  ['answer', 'Issue comment'],
  ['investigate', 'Scheduled check'],
  ['retry', 'Retry'],
  ['part', 'Card part'],
  ['aikido', 'Aikido'],
  ['vanta', 'Vanta'],
  ['docker', 'Docker'],
  ['uptimerobot', 'UptimeRobot'],
  ['google-cloud-logging', 'Cloud Logging'],
]);

/**
 * Names the source a trigger key starts with.
 * @param source The first word of the trigger key, such as `linear`.
 * @returns "Linear issue", "Feed" for a source this list does not name, or nothing without a source.
 */
function sourceOf(source: string): string {
  return source === '' ? '' : (sources.get(source) ?? 'Feed');
}

/**
 * Says who started a run: the member's name or email, or for a run no member started, where it came from. edgard names such a run by its trigger key, such as `github:acme/web#13`.
 * @param who The run's `who` as edgard sends it.
 * @returns "lena@example.com", "GitHub issue", or "Feed" for a source this list does not name.
 */
export function starterOf(who: string): string {
  const source = /^([a-z][a-z0-9-]*):/.exec(who)?.[1];
  return source === undefined ? who : sourceOf(source);
}

/** The chip each run outcome shows: its words, and the state that colors it. */
const outcomeLooks = {
  review: { state: 'waiting', label: 'Ready for review' },
  merged: { state: 'succeeded', label: 'Merged' },
  closed: { state: 'cancelled', label: 'Closed unmerged' },
  declined: { state: 'declined', label: 'Declined' },
  replaced: { state: 'cancelled', label: 'Replaced' },
} as const satisfies Record<RunOutcome, { state: ShownState; label: string }>;

/** How a run's chip shows it: a state, and the words that replace the state's own. */
export type RunStatus = { readonly state: ShownState; readonly label?: string | undefined };

/**
 * Reads how a run's chip shows it: what the run came to, when the server knows more than its state, else its state.
 * @param run The run's state and outcome.
 * @returns "Merged", "Ready for review", "Declined" and the like, or the state alone.
 */
export function statusOf(run: {
  readonly state: RunState;
  readonly outcome?: RunOutcome | undefined;
}): RunStatus {
  return run.outcome === undefined ? { state: run.state } : outcomeLooks[run.outcome];
}

/** A ticket as a list shows it: its short name, where it opens, and whether the run is a revision or a retry of it. */
export type TicketLink = {
  readonly label: string;
  readonly href?: string | undefined;
  readonly meta?: string | undefined;
};

/** What a ticket is named from, as edgard sends a run. */
export type TicketFacts = Pick<
  RunListItem,
  'ticket' | 'ticketKey' | 'ticketUrl' | 'source' | 'revision'
>;

/**
 * Reads a GitHub issue a ticket names, as `owner/name#13`; the owner is dropped, as Chat's # menu names runs.
 * @param shown The ticket or its key.
 * @returns "web#13" and the issue's address, or undefined for any other ticket.
 */
function issueOf(shown: string): { readonly label: string; readonly href: string } | undefined {
  const issue = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})#(\d+)$/.exec(shown);
  const [, owner, name, number] = issue ?? [];
  if (owner === undefined || name === undefined || number === undefined) return undefined;
  return {
    label: `${name}#${number}`,
    href: `https://github.com/${owner}/${name}/issues/${number}`,
  };
}

/**
 * Says which try at its ticket a run is.
 * @param run The run's ticket facts.
 * @returns "revision 2", "retry", or undefined for the card's own run.
 */
function noteOf(run: TicketFacts): string | undefined {
  if (run.revision !== undefined) return `revision ${run.revision}`;
  return run.source === 'retry' ? 'retry' : undefined;
}

/**
 * Names a run's ticket for a list: the card's short key or the GitHub issue, noted "revision 2" or "retry", else what started the run, since a tracker's own id means nothing to a person. It links to the page the tracker stored, else the GitHub issue.
 * @param run The run's ticket facts.
 * @returns "ENG-412", "web#13" or "Aikido", with its address and note when it has them.
 */
export function ticketOf(run: TicketFacts): TicketLink {
  const issue = issueOf(run.ticketKey ?? run.ticket);
  const href = run.ticketUrl ?? issue?.href;
  const card = issue?.label ?? run.ticketKey;
  const meta = noteOf(run);
  return {
    label: card ?? sourceOf(run.source),
    ...(href === undefined ? {} : { href }),
    ...(card === undefined || meta === undefined ? {} : { meta }),
  };
}

/**
 * Writes when a run started for its row: the clock today, else the day and the clock.
 * @param instant When the run was created.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns "09:44", "Yesterday 14:02", "Tue 08:30" or "Nov 3 08:30".
 */
export function whenOf(instant: string, now: Date, zone: string): string {
  const day = startedOf(instant, now, zone);
  const clock = clockOf(instant, zone);
  return day === clock ? clock : `${day} ${clock}`;
}

/**
 * Maps one run list row to a Runs table row. Started is when the run was created, the order the list keeps.
 * @param item The row as edgard sends it.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The table row; a queued run has no time or cost yet.
 */
export function rowOf(item: RunListItem, now: Date, zone: string): RunRow {
  const started = item.state !== 'pending';
  return {
    id: item.runId,
    started: whenOf(item.createdAt, now, zone),
    ticket: ticketOf(item),
    title: item.title,
    stage: stageWords(item.stage),
    status: statusOf(item),
    startedBy: starterOf(item.who),
    tookSeconds: started ? item.elapsedSeconds : undefined,
    costCents: started ? item.costCents : undefined,
  };
}

/**
 * Maps one page of runs to the Runs table.
 * @param page The page as edgard sends it.
 * @param address The page number and size it was read for.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The table's rows, the count of each tab, the tally and the page.
 */
export function runsOf(
  page: OutputOf<'runsList'>,
  address: Pick<RunsAddress, 'page' | 'size'>,
  now: Date,
  zone: string,
): RunsData {
  const { total } = page;
  return {
    rows: page.runs.map((item) => rowOf(item, now, zone)),
    counts: page.counts,
    summary:
      total === 0 ? 'No runs' : `${total.toLocaleString('en-US')} ${total === 1 ? 'run' : 'runs'}`,
    page: { index: address.page, size: address.size, total },
  };
}

/** The run history panel's data, without its close handler. */
export type History = Omit<HistoryPanelProps, 'onClose'>;

/**
 * Maps every run of one ticket to the history panel beside the run page.
 * @param ticket The ticket.
 * @param items Its runs, newest first.
 * @returns The panel's title, note and chain of runs; a run still working shows its cost as approximate.
 */
export function historyOf(ticket: string, items: readonly RunListItem[]): History {
  const cents = items.reduce((sum, item) => sum + item.costCents, 0);
  const runs = items.length === 1 ? '1 run' : `${items.length} runs`;
  return {
    ticket,
    title: `${runs} · ${formatCents(cents)} in all`,
    note:
      items.length === 0
        ? 'No runs of this ticket are left to show.'
        : 'Every run of this ticket, newest first.',
    runs: items.map((item) => ({
      id: item.runId,
      state: item.state,
      title: item.title,
      costCents: item.costCents,
      detail: item.detail,
      approximate: item.state === 'running' || item.state === 'claimed' || item.state === 'waiting',
    })),
  };
}
