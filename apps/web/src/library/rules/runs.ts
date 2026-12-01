import type { InputOf, OutputOf, RunListItem, RunOutcome, RunState } from '@edgar/contracts';
import {
  formatCents,
  formatDuration,
  type RunListItem as ListRow,
  type ShownState,
} from '@edgar/ui/data-display';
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
    ticketOwner: address.ticketOwner,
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
  const { project, startedBy, ticketOwner, stage, repository, when } = filters;
  return {
    ...(project === undefined ? {} : { project }),
    ...(startedBy === undefined ? {} : { startedBy: startedBy === 'me' ? 'Me' : startedBy }),
    ...(ticketOwner === undefined ? {} : { ticketOwner }),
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
 * shortcut: repositories come from the forge tickets of the runs on this page, and ticket owners from the owners of those runs; list them all once the API sends them.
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
    ticketOwner: plain(page?.runs.map((run) => run.ticketOwner?.name) ?? [], filters.ticketOwner),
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
 * Writes a span of time for a Home row.
 * @param seconds The span.
 * @returns "under a minute", "12 min", or "1h 05m" past an hour.
 */
function spanOf(seconds: number): string {
  if (seconds < 60) return 'under a minute';
  return seconds < 3600 ? `${Math.floor(seconds / 60)} min` : formatDuration(seconds);
}

/**
 * Counts the seconds from a moment to now.
 * @param instant An ISO time.
 * @param now The moment the page is drawn.
 * @returns The seconds, never below zero.
 */
function sinceOf(instant: string, now: Date): number {
  return Math.max(0, (now.getTime() - new Date(instant).getTime()) / 1000);
}

/**
 * Reads a pull request's number from its address.
 * @param url The pull request's page.
 * @returns "PR #482", or undefined without one.
 */
function pullOf(url: string | undefined): string | undefined {
  const number = url === undefined ? undefined : /\/pull\/(\d+)/.exec(url)?.[1];
  return number === undefined ? undefined : `PR #${number}`;
}

/**
 * Joins the parts of a muted note that are present.
 * @param parts The parts, some missing.
 * @returns "PR #482 · revision 2", or undefined when none is present.
 */
function noteFrom(parts: readonly (string | undefined)[]): string | undefined {
  const present = parts.filter((part) => part !== undefined && part !== '');
  return present.length === 0 ? undefined : present.join(' · ');
}

/**
 * Capitalizes a step name or a reason for a row.
 * @param text The words.
 * @returns The words with a capital first letter.
 */
function capitalOf(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What a Home row says after its title: the run's step, its note, its bar, its button and its end. */
type RowWords = Omit<ListRow, 'key' | 'state' | 'ticket' | 'ticketHref' | 'title'>;

/**
 * Says what a run waits on a person for: a question, a pull request to review, or an approval or a look.
 * @param item The run.
 * @param now The moment the page is drawn.
 * @returns The row's words, with the button that opens the run for it.
 */
function waitingOf(item: RunListItem, now: Date): RowWords {
  const waited = spanOf(sinceOf(item.waitingSince ?? item.createdAt, now));
  if (item.needs === 'question') {
    return { what: 'Answer a question', sub: `asked ${waited} ago`, action: 'Answer', end: '' };
  }
  if (item.outcome === 'review') {
    const sub = noteFrom([pullOf(item.pullUrl), waited]);
    return { what: 'Review the pull request', sub, action: 'Open', end: '' };
  }
  const what = item.needs === 'approval' ? 'Approve' : capitalOf(item.detail || 'Take a look');
  const behalf = item.onBehalf === undefined ? undefined : `for ${item.onBehalf}`;
  return { what, sub: noteFrom([behalf, `waiting ${waited}`]), action: 'Open', end: '' };
}

/**
 * Says what a finished run came to, where it stopped, and when it finished.
 * @param item The run.
 * @param zone The zone clocks are shown in.
 * @returns The row's words, its outcome as a chip.
 */
function finishedOf(item: RunListItem, zone: string): RowWords {
  const status = statusOf(item);
  const stopped = item.stoppedAt === undefined ? undefined : capitalOf(item.stoppedAt);
  const what =
    stopped !== undefined && (status.state === 'failed' || status.state === 'declined')
      ? `${status.state === 'failed' ? 'Failed' : 'Declined'} at ${stopped}`
      : status.label;
  const pull = pullOf(item.pullUrl);
  const sub = pull === undefined ? item.detail : noteFrom([pull, ticketOf(item).meta]);
  const end = clockOf(item.finishedAt ?? item.createdAt, zone);
  return { what, whatState: status.state, sub: sub === '' ? undefined : sub, end };
}

/**
 * Says what a run in flight does: its step and stage with a bar, or that it waits for a worker.
 * @param item The run.
 * @param now The moment the page is drawn.
 * @returns The row's words; the end is how long it has run and what it cost when the reader may see costs, or how long it has queued.
 */
function flightOf(item: RunListItem, now: Date): RowWords {
  if (item.state === 'pending') {
    return { what: 'Waits for a worker', end: spanOf(sinceOf(item.createdAt, now)) };
  }
  const { current, total } = item.stage;
  const step = capitalOf(item.detail || 'Starting');
  return {
    what: total === 0 ? step : `${step} · stage ${current} of ${total}`,
    progress: total === 0 ? undefined : current / total,
    end:
      item.costCents === null
        ? spanOf(item.elapsedSeconds)
        : `${spanOf(item.elapsedSeconds)} · ${formatCents(item.costCents)}`,
  };
}

/**
 * Maps one run list row to a Home row: what the run waits for, does or came to.
 * @param item The row as edgard sends it.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The Home row.
 */
export function listItemOf(item: RunListItem, now: Date, zone: string): ListRow {
  const ticket = ticketOf(item);
  const words =
    item.outcome === 'deploying'
      ? finishedOf(item, zone)
      : item.state === 'waiting' || item.state === 'parked'
        ? waitingOf(item, now)
        : item.state === 'pending' || item.state === 'claimed' || item.state === 'running'
          ? flightOf(item, now)
          : finishedOf(item, zone);
  return {
    key: item.runId,
    state: item.state,
    ticket: ticket.label,
    ticketHref: ticket.href,
    title: item.title,
    ...words,
  };
}

/** The moment Home is drawn and the zone its clocks are shown in. */
export type HomeClock = { readonly now: Date; readonly zone: string };

/**
 * Maps the first page of each group to Home, the runs that finished today included; each group counts every run it holds, and a group with a next page links to all of them.
 * @param groups The first page of each group.
 * @param spent What the Finished group says today cost, empty for none.
 * @param clock The moment Home is drawn and its zone.
 * @returns Home's groups, how many runs each holds, and which hold more than they show.
 */
export function homeOf(groups: HomeGroups, spent: string, clock: HomeClock): HomeData {
  const { waiting, running, queued, finished } = groups;
  const rows = (page: OutputOf<'runsList'>) =>
    page.runs.map((item) => listItemOf(item, clock.now, clock.zone));
  return {
    waiting: rows(waiting),
    running: rows(running),
    queued: {
      items: rows(queued),
      note: queued.total === 0 ? '' : `${queued.total} queued`,
    },
    finished: { items: rows(finished), cost: spent },
    counts: {
      waiting: waiting.total,
      running: running.total,
      queued: queued.total,
      finished: finished.total,
    },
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

/** A trigger key that is only an id, with no source before it, as a demo run has. */
const bareId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a run EDGAR itself started shows in Started by and, when it has no card, in Ticket, by the source its trigger key names; an extension's source is named by the title the server sends. */
const sources = new Map([
  ['revise', 'Issue comment'],
  ['answer', 'Issue comment'],
  ['investigate', 'Scheduled check'],
  ['retry', 'Retry'],
  ['part', 'Card part'],
]);

/**
 * Names the source a trigger key starts with.
 * @param source The first word of the trigger key, such as `linear`.
 * @param name The title the source's extension declares, when the server sent one.
 * @returns The title, such as "Linear", EDGAR's own word, such as "Retry", "Feed" for a source neither names, or nothing without a source.
 */
function sourceOf(source: string, name: string | undefined): string {
  return source === '' ? '' : (name ?? sources.get(source) ?? 'Feed');
}

/**
 * Names what started a run, or for a retry what started its ticket's first run.
 * @param run The run's source and origin with their names.
 * @returns The name, or nothing without a source.
 */
function startedFrom(run: RunNaming): string {
  return run.origin === undefined
    ? sourceOf(run.source ?? '', run.sourceName)
    : sourceOf(run.origin, run.originName);
}

/**
 * Says who started a run: the member's name or email, or for a run no member started, where it came from. edgard names such a run by its trigger key, such as `github:acme/web#13`.
 * @param run The run's `who` as edgard sends it, and the title of its source when the server sent one.
 * @returns "lena@example.com", "GitHub", "Feed" for a source nothing names, or "EDGAR" for a run whose key is a bare id, such as a demo run.
 */
export function starterOf(run: Pick<RunListItem, 'who' | 'sourceName'>): string {
  if (bareId.test(run.who)) return 'EDGAR';
  const source = /^([a-z][a-z0-9-]*):/.exec(run.who)?.[1];
  return source === undefined ? run.who : sourceOf(source, run.sourceName);
}

/** The chip each run outcome shows: its words, and the state that colors it. */
const outcomeLooks = {
  review: { state: 'waiting', label: 'Ready for review' },
  deploying: { state: 'succeeded', label: 'Merged · waiting for the deploy' },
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
  | 'ticket'
  | 'ticketKey'
  | 'ticketUrl'
  | 'source'
  | 'origin'
  | 'sourceName'
  | 'originName'
  | 'revision'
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

/** What a run is named from where edgard may not say what started it. */
export type RunNaming = Pick<TicketFacts, 'ticket' | 'ticketKey'> &
  Partial<Pick<TicketFacts, 'source' | 'origin' | 'sourceName' | 'originName' | 'revision'>>;

/**
 * Says which try at its ticket a run is.
 * @param run The run's ticket facts.
 * @returns "revision 2", "retry", or undefined for the card's own run.
 */
export function noteOf(run: RunNaming): string | undefined {
  if (run.revision !== undefined) return `revision ${run.revision}`;
  return run.source === 'retry' ? 'retry' : undefined;
}

/**
 * Names a run for a place that shows one name: the card's short key or the GitHub issue, else what started it, or for a retry what started its ticket's first run, and "run", never a piece of its id.
 * @param run The run's ticket facts; a run without its source is named "Run".
 * @returns "ENG-412", "web#13", "Cloud Logging run" or "Run".
 */
export function runNameOf(run: RunNaming): string {
  const card = issueOf(run.ticketKey ?? run.ticket)?.label ?? run.ticketKey;
  if (card !== undefined) return card;
  const source = startedFrom(run);
  return source === '' ? 'Run' : `${source} run`;
}

/**
 * Names a run's ticket for a list: the card's short key or the GitHub issue, noted "revision 2" or "retry", else what started the run, or for a retry what started its ticket's first run, noted "retry", since a tracker's own id means nothing to a person. It links to the page the tracker stored, else the GitHub issue.
 * @param run The run's ticket facts.
 * @returns "ENG-412", "web#13" or "Aikido", with its address and note when it has them.
 */
export function ticketOf(run: TicketFacts): TicketLink {
  const issue = issueOf(run.ticketKey ?? run.ticket);
  const href = run.ticketUrl ?? issue?.href;
  const card = issue?.label ?? run.ticketKey;
  const meta = noteOf(run);
  return {
    label: card ?? startedFrom(run),
    ...(href === undefined ? {} : { href }),
    ...((card ?? run.origin) === undefined || meta === undefined ? {} : { meta }),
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
 * @returns The table row, with who owns its card and the pull request it opened; a queued run has no time or cost yet.
 */
export function rowOf(item: RunListItem, now: Date, zone: string): RunRow {
  const started = item.state !== 'pending';
  return {
    id: item.runId,
    version: item.version,
    started: whenOf(item.createdAt, now, zone),
    ticket: ticketOf(item),
    title: item.title,
    stage:
      item.stoppedAt === undefined
        ? stageWords(item.stage)
        : `Stopped at ${capitalOf(item.stoppedAt)}`,
    status: statusOf(item),
    startedBy: starterOf(item),
    tookSeconds: started ? item.elapsedSeconds : undefined,
    costCents: started ? (item.costCents ?? undefined) : undefined,
    ticketOwner: item.ticketOwner,
    pullUrl: item.pullUrl,
    branch: item.branch,
    needs: item.needs ?? undefined,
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
export type History = Omit<HistoryPanelProps, 'onClose' | 'failed'>;

/**
 * Maps every run of one ticket to the history panel beside the run page; each run is named by its revision, or else when it started, and links to its page.
 * @param ticket The ticket as the run page names it.
 * @param items Its runs, newest first.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The panel's title, note and chain of runs; a run still working shows its cost as approximate, and no cost shows to a reader who may not see costs.
 */
export function historyOf(
  ticket: string,
  items: readonly RunListItem[],
  now: Date,
  zone: string,
): History {
  const costs = items.flatMap((item) => (item.costCents === null ? [] : [item.costCents]));
  const cents = costs.reduce((sum, cost) => sum + cost, 0);
  const runs = items.length === 1 ? '1 run' : `${items.length} runs`;
  return {
    ticket,
    title: costs.length < items.length ? runs : `${runs} · ${formatCents(cents)} in all`,
    note:
      items.length === 0
        ? 'No runs of this ticket are left to show.'
        : 'Every run of this ticket, newest first.',
    runs: items.map((item) => ({
      key: item.runId,
      id: noteOf(item) ?? whenOf(item.createdAt, now, zone),
      href: `/runs/${encodeURIComponent(item.runId)}`,
      state: item.state,
      title: item.title,
      costCents: item.costCents ?? undefined,
      detail: item.detail,
      approximate: item.state === 'running' || item.state === 'claimed' || item.state === 'waiting',
    })),
  };
}
