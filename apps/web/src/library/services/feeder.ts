import type { Client, OutputOf, Refusal, RunState } from '@edgar/contracts';
import type { FeedItem, FeedItemDetail, FeederData, Remote, Triage } from '@edgar/ui/screens';
import type { Paging } from '#web/library/rules/address';
import { agoOf, clockOf, startedOf } from '#web/library/rules/format';
import { refusalStateOf } from '#web/library/rules/outcome';

/** One feeder for its page, or `unavailable` when the server did not answer, or a mount that feeds no project the reader sees, or the refusal that denies it or finds nothing. */
export type FeederLoad =
  | { readonly kind: 'refused'; readonly refusal: Refusal }
  | { readonly kind: 'unfed'; readonly mount: string }
  | { readonly kind: 'loaded'; readonly feeder: Remote<FeederData, 'unavailable'> };

type Project = OutputOf<'feeder'>['projects'][number];

type Item = OutputOf<'feederItems'>['items'][number];

/** What a run in each state means for the item that started it. */
const runTriage = {
  pending: { kind: 'run', label: 'Run queued' },
  claimed: { kind: 'run', label: 'Running' },
  running: { kind: 'run', label: 'Running' },
  waiting: { kind: 'asked', label: 'Waiting on someone' },
  succeeded: { kind: 'merged', label: 'Done' },
  failed: { kind: 'held', label: 'Run failed' },
  cancelled: { kind: 'ignored', label: 'Stopped' },
  parked: { kind: 'held', label: 'Run parked' },
} as const satisfies Record<RunState, Triage>;

/** What each upstream state means for an item that started no run. */
export const upstream = { open: 'Open', closed: 'Closed', merged: 'Merged' } as const;

/**
 * Says when something happened, as a sentence reads it: the clock alone today, else the day and the clock.
 * @param instant An ISO time.
 * @param now The moment the page is drawn.
 * @param zone The reader's IANA zone.
 * @returns "at 14:22" or "on Tue, 14:22".
 */
export function whenOf(instant: string, now: Date, zone: string): string {
  const day = startedOf(instant, now, zone);
  const clock = clockOf(instant, zone);
  return day === clock ? `at ${clock}` : `on ${day}, ${clock}`;
}

/**
 * Says when something happened in the panel: the clock alone today, else the day and the clock.
 * @param instant An ISO time, or null when the sighting kept none.
 * @param now The moment the page is drawn.
 * @param zone The reader's IANA zone.
 * @returns "10:21", "Nov 28, 08:02", or "Not known".
 */
export function momentOf(instant: string | null, now: Date, zone: string): string {
  if (instant === null) return 'Not known';
  const day = startedOf(instant, now, zone);
  const clock = clockOf(instant, zone);
  return day === clock ? clock : `${day}, ${clock}`;
}

/**
 * Says what came of an item: its run's state or outcome, or no run.
 * @param item The item.
 * @returns The chip's kind and words.
 */
export function triageOf(item: Pick<Item, 'run'>): Triage {
  if (item.run === null) return { kind: 'held', label: 'No run' };
  if (item.run.outcome === 'declined') return { kind: 'ignored', label: 'Nothing to do' };
  if (item.run.outcome === 'review') return { kind: 'asked', label: 'Pull request to review' };
  return runTriage[item.run.state];
}

/**
 * Builds the row of one item.
 * @param item The item.
 * @param now The moment the page is drawn.
 * @param zone The reader's IANA zone.
 * @returns The row.
 */
function rowOf(item: Item, now: Date, zone: string): FeedItem {
  return {
    id: item.id,
    cameIn: startedOf(item.receivedAt, now, zone),
    title: item.title,
    sub: `${item.project} · ${item.feed}`,
    triage: triageOf(item),
    result: resultOf(item),
  };
}

/**
 * Says what the Run column shows: the run's short id, or for an item with none whether it is still open upstream.
 * @param item The item.
 * @returns "Run 0193a4f2", "Not started" or "Closed upstream".
 */
function resultOf(item: Item): string {
  if (item.run !== null) return `Run ${item.run.runId.slice(0, 8)}`;
  return item.state === null || item.state === 'open'
    ? 'Not started'
    : `${upstream[item.state]} upstream`;
}

/**
 * Builds the panel behind one item: when it came in, its state upstream, its run, and its text.
 * @param item The item.
 * @param now The moment the page is drawn.
 * @param zone The reader's IANA zone.
 * @returns The panel's data.
 */
function detailOf(item: Item, now: Date, zone: string): FeedItemDetail {
  const triage = triageOf(item);
  return {
    sub: `${item.project} · ${item.feed} · came in ${startedOf(item.receivedAt, now, zone)}`,
    properties: [
      {
        label: 'Came in',
        value: momentOf(item.receivedAt, now, zone),
      },
      ...(item.state === null ? [] : [{ label: 'Upstream', value: upstream[item.state] }]),
      ...(item.run === null
        ? []
        : [{ label: 'Run', value: `${item.run.runId.slice(0, 8)} · ${triage.label}` }]),
    ],
    text: item.body,
    time: clockOf(item.receivedAt, zone),
    ...(item.run === null ? {} : { runId: item.run.runId }),
  };
}

/**
 * Maps a page of items onto the feeder's rows and panels.
 * @param items The page.
 * @param now The moment the page is drawn.
 * @param zone The reader's IANA zone.
 * @returns The rows and the panel behind each.
 */
function itemsOf(
  items: readonly Item[],
  now: Date,
  zone: string,
): Pick<FeederData, 'items' | 'details'> {
  return {
    items: items.map((item) => rowOf(item, now, zone)),
    details: Object.fromEntries(items.map((item) => [item.id, detailOf(item, now, zone)])),
  };
}

/**
 * Says who paused a project's feeders, when and why, and what Resume does.
 * @param project The project.
 * @param zone The reader's IANA zone.
 * @param now The moment the page is drawn.
 * @returns The sentence, or undefined while the feeders are polled.
 */
export function pausedOf(project: Project, now: Date, zone: string): string | undefined {
  if (project.status !== 'paused') return undefined;
  const who = project.paused?.by ?? 'EDGAR';
  const when = project.paused === null ? '' : ` ${whenOf(project.paused.at, now, zone)}`;
  const reason = project.paused?.reason ?? null;
  const why = reason === null ? '' : `: “${reason}”`;
  return `Paused by ${who}${when}${why}. Nothing new is read until you resume; then it reads what changed while it was off.`;
}

/**
 * Maps a feeder and one page of its items onto the feeder screen, for one of the projects it feeds.
 * @param feeder The feeder route's answer.
 * @param project The project shown.
 * @param items The page of its items.
 * @param paging The page's number and size.
 * @param now The moment the page is drawn.
 * @param zone The reader's IANA zone.
 * @returns What the feeder screen shows.
 */
export function feederOf(
  feeder: OutputOf<'feeder'>,
  project: Project,
  items: OutputOf<'feederItems'>,
  paging: Paging,
  now: Date,
  zone: string,
): FeederData {
  const read = project.readAt === null ? 'not read yet' : `read ${agoOf(project.readAt, now)}`;
  const failing =
    project.failures === 0
      ? ''
      : ` · last ${project.failures} reads failed (\`${project.lastFailure ?? 'unknown'}\`)`;
  const paused = pausedOf(project, now, zone);
  return {
    id: feeder.mount,
    name: feeder.mount,
    meta: `project \`${project.project}\` · ${read}${failing}`,
    title: `What ${feeder.mount} brought in`,
    tiles: [
      { label: 'Came in, 7 days', value: String(project.week.came) },
      { label: 'Started a run', value: String(project.week.started) },
      { label: 'Nothing to do', value: String(project.week.declined) },
      { label: 'No run yet', value: String(project.week.waiting) },
    ],
    ...itemsOf(items.items, now, zone),
    page: { index: paging.page, size: paging.size, total: items.count },
    ...(paused === undefined ? {} : { paused }),
    project: project.project,
    projects: feeder.projects.map((each) => each.project),
  };
}

/**
 * Turns a refusal into what the page shows: the screen's Retry when the server did not answer, else the refused page.
 * @param refusal The refusal.
 * @returns The feeder's load.
 */
function refusedOf(refusal: Refusal): FeederLoad {
  return refusalStateOf(refusal) === 'failed'
    ? { kind: 'loaded', feeder: { state: 'loaded', result: { ok: false, error: 'unavailable' } } }
    : { kind: 'refused', refusal };
}

/**
 * Reads one feeder mount and one page of what it brought in to the project asked for, or to the first it feeds.
 * @param client The client for this request.
 * @param mount The mount id.
 * @param asked The project the address names, if any.
 * @param paging The page's number and size.
 * @param now The moment the page is drawn.
 * @param zone The reader's IANA zone.
 * @returns The feeder, the mount when it feeds no project the reader sees, or the refusal.
 */
export async function loadFeeder(
  client: Client,
  mount: string,
  asked: string | undefined,
  paging: Paging,
  now: Date,
  zone: string,
): Promise<FeederLoad> {
  const feeder = await client.call('feeder', { mountId: mount });
  if (!feeder.ok) return refusedOf(feeder.error);
  const project =
    feeder.value.projects.find((each) => each.project === asked) ?? feeder.value.projects[0];
  if (project === undefined) return { kind: 'unfed', mount: feeder.value.mount };
  const items = await client.call('feederItems', {
    mountId: mount,
    project: project.project,
    limit: paging.size,
    offset: (paging.page - 1) * paging.size,
  });
  if (!items.ok) return refusedOf(items.error);
  const value = feederOf(feeder.value, project, items.value, paging, now, zone);
  return { kind: 'loaded', feeder: { state: 'loaded', result: { ok: true, value } } };
}
