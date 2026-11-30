import type { Client, Outcome } from '@edgar/contracts';
import { formatCents } from '@edgar/ui/data-display';
import type { HomeData, HomeNeed, Remote, RunSummary } from '@edgar/ui/screens';
import type { HomeAddress } from '#web/library/rules/address';
import { needOf } from '#web/library/rules/decide';
import { dayOf, midnightOf } from '#web/library/rules/format';
import { remoteOf, valueOf } from '#web/library/rules/outcome';
import { homeOf, type HomeGroups } from '#web/library/rules/runs';
import { summaryOf } from '#web/library/rules/summary';

/** The run selected on Home: its summary, what it needs, and the approval it waits on. */
type Selected = {
  readonly key: string;
  readonly summary: RunSummary;
  readonly need: HomeNeed | undefined;
  readonly decision: { readonly approvalId: string; readonly version: number } | undefined;
};

/** Everything Home shows: the groups of the project shown, or of every project, and the projects the menu offers. */
export type HomeLoad = {
  readonly home: Remote<HomeData, 'unavailable'>;
  readonly mine: HomeData | undefined;
  readonly mineCount: number | undefined;
  readonly spend: { readonly today: string } | undefined;
  readonly project: string | undefined;
  readonly projects: readonly string[];
  readonly selected: Selected | undefined;
};

/**
 * Reads the run selected on Home with what its panel needs.
 * @param client The client for this request.
 * @param runId The selected run.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The selection, or undefined when the run did not load.
 */
async function selectedOf(
  client: Client,
  runId: string,
  now: Date,
  zone: string,
): Promise<Selected | undefined> {
  const detail = await client.call('runsGet', { runId });
  if (!detail.ok) return undefined;
  const run = detail.value;
  const [timeline, changes, checks] = await Promise.all([
    client.call('runsTimeline', { runId }),
    run.approval === null ? undefined : client.call('runsChanges', { runId }),
    run.approval === null ? undefined : client.call('runsChecks', { runId }),
  ]);
  return {
    key: run.runId,
    summary: summaryOf(run, valueOf(timeline), now, zone),
    need: needOf(run, changes && valueOf(changes), checks && valueOf(checks)),
    decision:
      run.approval === null
        ? undefined
        : { approvalId: run.approval.approvalId, version: run.approval.version },
  };
}

/** How many runs each Home group shows before its link to all of them. */
const groupLimit = 10;

/**
 * Reads the first page of each group: everyone's, or only the runs the signed-in person started, in one project or every one; the finished group holds the runs that finished since midnight.
 * @param client The client for this request.
 * @param startedBy `me` for the person's own runs, undefined for everyone's.
 * @param project The project shown, or undefined for every project.
 * @param midnight When today began, as an ISO time.
 * @returns The pages, or the first refusal.
 */
async function groupsOf(
  client: Client,
  startedBy: 'me' | undefined,
  project: string | undefined,
  midnight: string,
): Promise<Outcome<HomeGroups>> {
  const shared = { startedBy, project, limit: groupLimit };
  const [waiting, running, queued, finished] = await Promise.all([
    client.call('runsList', { phase: 'waiting', ...shared }),
    client.call('runsList', { phase: 'running', ...shared }),
    client.call('runsList', { phase: 'queued', ...shared }),
    client.call('runsList', { phase: 'finished', finishedSince: midnight, ...shared }),
  ]);
  if (!waiting.ok) return waiting;
  if (!running.ok) return running;
  if (!queued.ok) return queued;
  if (!finished.ok) return finished;
  return {
    ok: true,
    value: {
      waiting: waiting.value,
      running: running.value,
      queued: queued.value,
      finished: finished.value,
    },
  };
}

/**
 * Counts every open run the person started, past each group's first page, from the counts a run list sends.
 * @param groups The first page of each of the person's groups.
 * @returns The count, or undefined for none.
 */
function countOf(groups: HomeGroups): number | undefined {
  const { waiting, running, queued } = groups.waiting.counts;
  const count = waiting + running + queued;
  return count === 0 ? undefined : count;
}

/**
 * Says what Finished today ends with: today's estimated spend, that it did not load, or nothing for a person who may not see costs.
 * @param hidden Whether the person may not see costs.
 * @param cents Today's spend, or undefined when it did not load.
 * @returns The words.
 */
function spentOf(hidden: boolean, cents: number | undefined): string {
  if (hidden) return '';
  return cents === undefined ? 'Spend didn’t load' : `Est. ${formatCents(cents)} spent today`;
}

/**
 * Reads Home: the first page of each open group, everyone's and the person's, in the project shown, today's spend, the projects the menu offers, and the selected run.
 * Today's estimated spend is the project's when one is shown, counted in the display zone; the person's own runs show none, since spend is not recorded per person. edgar.toml sets no money limit, so none is shown. Only an Admin may read spend, so no one else is shown any and Usage is not asked.
 * @param client The client for this request.
 * @param address The project shown and the run selected, from the address.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @param costs Whether the person may see costs.
 * @returns What Home shows.
 */
export async function loadHome(
  client: Client,
  address: HomeAddress,
  now: Date,
  zone: string,
  costs: boolean,
): Promise<HomeLoad> {
  const today = dayOf(now, zone);
  const { project, run: selected } = address;
  const [everyone, own, usage, panel] = await Promise.all([
    groupsOf(client, undefined, project, midnightOf(now, zone)),
    groupsOf(client, 'me', project, midnightOf(now, zone)),
    costs ? client.call('usage', { from: today, to: today, project, zone, by: 'day' }) : undefined,
    selected === undefined ? undefined : selectedOf(client, selected, now, zone),
  ]);
  const seen = everyone.ok ? everyone.value.waiting.projects : [];
  const cents = usage?.ok === true ? usage.value.totalCents : undefined;
  const spent = spentOf(usage === undefined, cents);
  const home = remoteOf(
    everyone.ok ? { ok: true, value: homeOf(everyone.value, spent, { now, zone }) } : everyone,
  );
  return {
    home,
    mine: own.ok ? homeOf(own.value, '', { now, zone }) : undefined,
    mineCount: own.ok ? countOf(own.value) : undefined,
    spend:
      usage === undefined ? undefined : { today: cents === undefined ? '—' : formatCents(cents) },
    project,
    projects: project === undefined || seen.includes(project) ? seen : [project, ...seen],
    selected: panel,
  };
}
