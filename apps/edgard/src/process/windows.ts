import {
  collectorFinding,
  collectorPrint,
  type OpenIncident,
  type WindowFinding,
  type WindowInput,
  type WindowPorts,
} from '@edgar/extension-workflows';
import { repositoryPrivate, type Project } from '@edgar/configuration';
import {
  codeBlock,
  err,
  incidentMarker,
  markedIncident,
  ok,
  problem,
  projectId,
  sourceMarker,
  type CallFailure,
  type Filing as SourceFiling,
  type LogSource,
  type MicroUsd,
  type Problem,
  type Result,
  type Tracker,
} from '@edgar/core';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import {
  owe,
  startWindows,
  type LocalContext,
  type WindowSchedule,
  type Workflow,
} from '@edgar/engine';
import { failure, storedOf } from '../cards/records';
import { errors } from '../error';
import { pollBounds, watchLoop } from './feeds';
import type { Logger } from './logger';

/** The label every card a window files wears, which is how the next window finds the incidents still open. */
const incidentLabel = 'incident';

/** How many open incidents a window reads at most, the most the investigator is shown. */
const openCards = 100;

/** How many pages of open incidents a window reads at most. */
const openPages = 5;

/** What a pass of the window watch starts runs with: the window workflows, the release, the time, the trackers that can file findings, and each run's money cap. */
interface WindowPass {
  readonly investigate: Pick<Workflow, 'name' | 'fingerprint'>;
  readonly file: Pick<Workflow, 'name' | 'fingerprint'>;
  readonly release: string;
  readonly now: Date;
  readonly filing: ReadonlySet<string>;
  readonly budget: MicroUsd;
}

/**
 * The failure of a window on a tracker that cannot list its open incidents or file a card.
 * @param tracker The tracker's mount id.
 * @returns A permanent, unsent error_window_filing_unsupported.
 */
function unsupported(tracker: string): Result<never, CallFailure & Problem> {
  return err(failure(problem(errors, 'error_window_filing_unsupported', { tracker })));
}

/**
 * Lists the mounts whose tracker can file window findings: it files cards and lists the open cards of a label.
 * @param trackers Every tracker built, by mount id.
 * @returns Those mount ids.
 */
export function filingTrackers(trackers: ReadonlyMap<string, Tracker>): ReadonlySet<string> {
  return new Set(
    [...trackers]
      .filter(([, tracker]) => tracker.file !== undefined && tracker.incidents !== undefined)
      .map(([mount]) => mount),
  );
}

/**
 * Lists the `[[investigate]]` entries whose tracker cannot file findings; their windows never start a run.
 * @param projects The workspace's projects.
 * @param filing The mounts whose tracker can file findings.
 * @returns Each such entry as `<project>/investigate: <source> on <tracker>`.
 */
export function unfiledWindows(
  projects: readonly Project[],
  filing: ReadonlySet<string>,
): readonly string[] {
  return projects.flatMap((project) =>
    project.file.investigate
      .filter((entry) => !filing.has(entry.tracker))
      .map(
        (entry) => `${project.file.project.name}/investigate: ${entry.source} on ${entry.tracker}`,
      ),
  );
}

/**
 * Reads the incidents Edgar recorded for cards it filed on a tracker.
 * @param database The worker's database.
 * @param tracker The tracker's mount id.
 * @param cards The cards' ids.
 * @returns Each recorded card's incident fingerprint, by card id, or the database failure.
 */
async function recordedIncidents(
  database: Database,
  tracker: string,
  cards: readonly string[],
): Promise<Result<ReadonlyMap<string, string>, DatabaseFailure>> {
  if (cards.length === 0) return ok(new Map());
  const rows = await transaction(database, async (open) =>
    ok(
      await open
        .selectFrom('filed_cards')
        .select(['card', 'fingerprint'])
        .where('tracker', '=', tracker)
        .where('card', 'in', cards)
        .where('fingerprint', 'is not', null)
        .execute(),
    ),
  );
  if (!rows.ok) return rows;
  return ok(
    new Map(
      rows.value.flatMap((row) => (row.fingerprint === null ? [] : [[row.card, row.fingerprint]])),
    ),
  );
}

/**
 * Reads the incidents a tracker still has open: its open cards that wear the incident label and track an incident, as Edgar recorded when it filed them or, for a card filed before cards were recorded, as its body's marker names, page by page, up to the cap.
 * @param database The worker's database.
 * @param tracker The tracker, and its mount id.
 * @param signal Cancels the reads.
 * @returns The open incidents, or the tracker's or the database's failure.
 */
async function openIncidents(
  database: Database,
  tracker: Required<Pick<Tracker, 'incidents'>> & { readonly mount: string },
  signal: AbortSignal,
): Promise<Result<readonly OpenIncident[], CallFailure>> {
  const found: OpenIncident[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < openPages && found.length < openCards; page += 1) {
    const query = { label: incidentLabel, cursor, limit: openCards - found.length };
    const listed = await tracker.incidents(query, signal);
    if (!listed.ok) return listed;
    const ids = listed.value.cards.map((card) => card.id);
    const recorded = await recordedIncidents(database, tracker.mount, ids);
    if (!recorded.ok) return recorded;
    for (const card of listed.value.cards) {
      const fingerprint = recorded.value.get(card.id) ?? markedIncident(card.body);
      if (fingerprint !== undefined && card.id.length <= 200)
        found.push({ fingerprint, title: card.title.slice(0, 500), target: card.id });
    }
    cursor = listed.value.next;
    if (cursor === null) break;
  }
  return ok(found.slice(0, openCards));
}

/** The part of a window run's input its cards name. */
const RunWindow = z.object({
  source: z.string().max(64),
  since: z.string().max(64),
  until: z.string().max(64),
});

/** What a window run's cards may show: whether the project's first repository is private, the run's log source, if known, its window, and the window's day in UTC, which its filing counts against. */
interface CardFacts {
  readonly private: boolean;
  readonly source: string | undefined;
  readonly since: string;
  readonly until: string;
  readonly day: string;
}

/**
 * Reads what a window run's cards may show: the source and window from the run's input, and whether its project's first repository is private; a run whose project or window cannot be read counts as public.
 * @param context The step's context, whose transaction the read joins.
 * @param projects The workspace's projects.
 * @returns The facts.
 */
async function cardFacts(context: LocalContext, projects: readonly Project[]): Promise<CardFacts> {
  const row = await context.transaction
    .selectFrom('runs')
    .innerJoin('projects', 'projects.id', 'runs.project_id')
    .select(['projects.slug', 'runs.input'])
    .where('runs.id', '=', context.runId)
    .executeTakeFirst();
  const window = RunWindow.safeParse(row?.input);
  const project = projects.find((entry) => entry.file.project.name === row?.slug);
  const until = window.success ? window.data.until : 'unknown';
  return {
    private: project !== undefined && repositoryPrivate(project),
    source: window.success ? window.data.source : undefined,
    since: window.success ? window.data.since : 'unknown',
    until,
    day: /^\d{4}-\d{2}-\d{2}/.test(until)
      ? until.slice(0, 10)
      : new Date().toISOString().slice(0, 10),
  };
}

/**
 * Writes what a finding says for people: what the investigator found and how often in which window, and only for a private repository where and the log lines it rests on, since a public card never shows a log line.
 * @param finding The finding.
 * @param facts Whether the repository is private, and the window.
 * @returns The text, without a marker.
 */
function findingText(finding: WindowFinding, facts: CardFacts): string {
  const summary = [
    finding.description,
    `Seen ${finding.seen} times between ${facts.since} and ${facts.until}.`,
  ];
  if (!facts.private) return summary.join('\n\n');
  const lines = finding.evidence.map((line) => `${line.first} to ${line.last}: ${line.sample}`);
  return [
    ...summary,
    `Service ${finding.service}, severity ${finding.severity}.`,
    ...(lines.length === 0 ? [] : ['Log lines:', codeBlock(lines.join('\n'))]),
  ].join('\n\n');
}

/** What filing a finding reads beyond the finding: the workspace's projects, which say whether a card may show log lines, and the log sources, which say how their cards are filed. */
interface FilingSetup {
  readonly projects: readonly Project[];
  readonly logs: ReadonlyMap<string, LogSource>;
}

/** Where one finding is filed, and what its cards may show: the step's context, the tracker, the run's log source, the card facts and how the source files. */
interface Filing {
  readonly context: LocalContext;
  readonly tracker: string;
  readonly source: string;
  readonly facts: CardFacts;
  readonly filing: SourceFiling | undefined;
}

/** One incident's row of the day ledger: how often it was seen and how much was told, and whether a card was filed and a note written that day. */
interface IncidentDay {
  readonly seen: number;
  readonly reported: number;
  readonly filed: boolean;
  readonly noted: boolean;
}

/** How many days back a note carries what came after the last note. */
const keptDays = 30;

/**
 * Takes the one writer lock of a tracker, source and day for the rest of the step's transaction, so windows that file at the same moment file one at a time.
 * @param where The filing.
 * @returns Once held.
 */
async function lockDay(where: Filing): Promise<void> {
  const key = `${where.tracker}:${where.source}:${where.facts.day}`;
  await sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`.execute(where.context.transaction);
}

/**
 * Adds a finding's sightings to its row of the day ledger, and when a card is filed for it marks the row filed with everything it saw told.
 * @param where The filing.
 * @param fingerprint The incident.
 * @param change How often it was seen now, and whether a card is filed for it.
 * @returns The row as it stands now.
 */
async function tally(
  where: Filing,
  fingerprint: string,
  change: { readonly seen: number; readonly filed: boolean },
): Promise<IncidentDay> {
  const { tracker, source, facts } = where;
  const counted = await sql<IncidentDay>`
    INSERT INTO incident_days (tracker, source, fingerprint, day, seen, reported, filed)
    VALUES (${tracker}, ${source}, ${fingerprint}, ${facts.day}::date, ${change.seen},
      CASE WHEN ${change.filed} THEN ${change.seen} ELSE 0 END, ${change.filed})
    ON CONFLICT (tracker, source, fingerprint, day) DO UPDATE SET
      seen = incident_days.seen + EXCLUDED.seen,
      filed = incident_days.filed OR EXCLUDED.filed,
      reported = CASE WHEN EXCLUDED.filed THEN incident_days.seen + EXCLUDED.seen ELSE incident_days.reported END
    RETURNING seen, reported, filed, noted`.execute(where.context.transaction);
  const [row] = counted.rows;
  if (row === undefined) throw new Error('the incident day was not written');
  return row;
}

/**
 * Reads an incident's row of the day ledger.
 * @param where The filing.
 * @param fingerprint The incident.
 * @returns The row, or undefined when the day has none.
 */
async function dayOf(where: Filing, fingerprint: string): Promise<IncidentDay | undefined> {
  const { tracker, source, facts } = where;
  const found = await sql<IncidentDay>`
    SELECT seen, reported, filed, noted FROM incident_days
    WHERE tracker = ${tracker} AND source = ${source} AND fingerprint = ${fingerprint}
      AND day = ${facts.day}::date`.execute(where.context.transaction);
  return found.rows[0];
}

/**
 * Counts the cards a source filed on a tracker on a day.
 * @param reader The transaction to read in.
 * @param day The tracker, the source and the day.
 * @param collector The day's collector, left out when given.
 * @returns The count.
 */
async function filedOnDay(
  reader: DatabaseTransaction,
  day: { readonly tracker: string; readonly source: string; readonly day: string },
  collector?: string,
): Promise<number> {
  const counted = await sql<{ readonly filed: number }>`
    SELECT count(*)::int AS filed FROM incident_days
    WHERE tracker = ${day.tracker} AND source = ${day.source} AND day = ${day.day}::date AND filed
      AND fingerprint IS DISTINCT FROM ${collector ?? null}`.execute(reader);
  return counted.rows[0]?.filed ?? 0;
}

/**
 * Writes the card a new finding files: its key, the same for its source, day and incident, so the tracker files it once; its title; its text with the source's marker and the incident's marker last; the incident label and the source's own label; and the source's team and assignee, assigned to nobody when it names no one.
 * @param where The filing.
 * @param finding The finding.
 * @param key The card's key.
 * @returns The card, as the JSON its file write owes.
 */
function cardOf(where: Filing, finding: WindowFinding, key: string): string {
  const { filing } = where;
  const markers = [sourceMarker(where.source), incidentMarker(finding.fingerprint)];
  return JSON.stringify({
    key,
    title: finding.title,
    body: `${findingText(finding, where.facts)}\n\n${markers.join('\n')}`,
    labels: filing?.label === undefined ? [incidentLabel] : [incidentLabel, filing.label],
    ...(filing?.team === undefined ? {} : { team: filing.team }),
    ...(filing?.assignee === undefined ? { assign: false } : { assignee: filing.assignee }),
  });
}

/**
 * Files a new card for a finding once a day, keyed by its source, day and incident, recorded with that source and incident, and marks its day filed.
 * @param where The filing.
 * @param finding The finding.
 * @param target The write's target, which is also the card's key.
 * @returns Once queued.
 */
async function fileCard(where: Filing, finding: WindowFinding, target: string): Promise<void> {
  const { context, tracker } = where;
  const desired = cardOf(where, finding, target);
  const runId = context.runId;
  const { source } = where;
  const { fingerprint } = finding;
  const write = { extension: tracker, target, slot: 'file', desired, runId, source, fingerprint };
  await owe(context.transaction, write);
  await tally(where, finding.fingerprint, { seen: finding.seen, filed: true });
}

/**
 * Counts a finding seen again on its open card, and writes that card's one note of the day: how often the incident was seen since the last note, carried from earlier days, so later windows of the day only count.
 * @param where The filing.
 * @param finding The finding, with its incident's card.
 * @param card The card.
 * @returns Once counted, and queued when it is the day's note.
 */
async function noteOccurrence(where: Filing, finding: WindowFinding, card: string): Promise<void> {
  const { context, tracker, source, facts } = where;
  const today = await tally(where, finding.fingerprint, { seen: finding.seen, filed: false });
  if (today.noted) return;
  const scope = sql`tracker = ${tracker} AND source = ${source} AND fingerprint = ${finding.fingerprint}
    AND day >= ${facts.day}::date - ${keptDays}::int`;
  const told = await sql<{ readonly untold: number }>`
    SELECT coalesce(sum(seen - reported), 0)::int AS untold FROM incident_days WHERE ${scope}`.execute(
    context.transaction,
  );
  await sql`UPDATE incident_days SET reported = seen, noted = noted OR day = ${facts.day}::date
    WHERE ${scope}`.execute(context.transaction);
  const untold = told.rows[0]?.untold ?? finding.seen;
  const desired = `Seen again ${untold} times since the last note. ${findingText(finding, facts)}`;
  const slot = `comment:incident-${facts.day}`;
  await owe(context.transaction, {
    extension: tracker,
    target: card,
    slot,
    desired,
    runId: context.runId,
  });
}

/**
 * Gathers findings onto the day's one collector: its card is filed once a day, keyed by the source and day, and every later finding of the day is only counted on it until the collector's card is seen open.
 * @param where The filing.
 * @param collector The collector's finding.
 * @returns Once queued or counted.
 */
async function fileCollector(where: Filing, collector: WindowFinding): Promise<void> {
  const today = await dayOf(where, collector.fingerprint);
  if (today?.filed === true) {
    await tally(where, collector.fingerprint, { seen: collector.seen, filed: false });
    return;
  }
  await fileCard(where, collector, `${where.source}:${where.facts.day}:collector`);
}

/**
 * Files a new finding under the day's one writer lock: a finding whose incident already has a card that day is only counted, one past the source's daily cap goes onto the day's collector, and any other gets its card.
 * @param where The filing.
 * @param finding The new finding.
 * @returns Once queued or counted.
 */
async function fileNew(where: Filing, finding: WindowFinding): Promise<void> {
  const { source, facts, filing } = where;
  const collector = collectorPrint(source, facts.day);
  if (finding.fingerprint === collector) return fileCollector(where, finding);
  const today = await dayOf(where, finding.fingerprint);
  if (today?.filed === true) {
    await tally(where, finding.fingerprint, { seen: finding.seen, filed: false });
    return;
  }
  const day = { tracker: where.tracker, source, day: facts.day };
  const spent =
    filing !== undefined &&
    (await filedOnDay(where.context.transaction, day, collector)) >= filing.dailyCap;
  if (!spent) return fileCard(where, finding, `${source}:${facts.day}:${finding.fingerprint}`);
  const window = { source, tracker: where.tracker, since: facts.since, until: facts.until };
  return fileCollector(
    where,
    collectorFinding([finding], { ...window, until: `${facts.day}T00:00:00.000Z` }, []),
  );
}

/**
 * Queues one finding on a tracker in the step's transaction, one writer per tracker, source and day: a finding seen again on its open card is counted, and noted once a day; a new one is filed as its source says, once a day per incident and within the source's daily cap. Filing it again, as a retried stage does, never queues a second card.
 * @param context The step's context.
 * @param tracker The tracker's mount id.
 * @param finding The finding.
 * @param setup The workspace's projects and the log sources.
 * @returns Once queued.
 */
async function fileFinding(
  context: LocalContext,
  tracker: string,
  finding: WindowFinding,
  setup: FilingSetup,
): Promise<void> {
  const facts = await cardFacts(context, setup.projects);
  const source = facts.source ?? 'unknown';
  const filing = setup.logs.get(source)?.filing;
  const where = { context, tracker, source, facts, filing };
  await lockDay(where);
  if (finding.status === 'seen_again' && finding.incident !== null)
    return noteOccurrence(where, finding, finding.incident);
  return fileNew(where, finding);
}

/**
 * Counts the cards a log source filed on a tracker on the window's day, its collector included.
 * @param database The worker's database.
 * @param input The window.
 * @returns The count, or the database failure.
 */
async function filedOn(
  database: Database,
  input: WindowInput,
): Promise<Result<number, DatabaseFailure>> {
  const day = { tracker: input.tracker, source: input.source, day: input.until.slice(0, 10) };
  return transaction(database, async (open) => ok(await filedOnDay(open, day)));
}

/**
 * Builds every outside effect of window.investigate and window.file: the stored inputs, the logs read through the mounted log sources, the open incidents listed on the tracker, the cards a source filed today, and each finding queued for it.
 * @param database The worker's database.
 * @param logs The log sources the `[[investigate]]` entries read, by mount id.
 * @param trackers Every tracker built, by mount id.
 * @param projects The workspace's projects.
 * @returns The ports; a tracker that cannot list or file cards is error_window_filing_unsupported.
 */
export function windowPorts(
  database: Database,
  logs: ReadonlyMap<string, LogSource>,
  trackers: ReadonlyMap<string, Tracker>,
  projects: readonly Project[],
): WindowPorts {
  return {
    stored: storedOf(database),
    logs,
    incidents: async (_context, tracker, signal) => {
      const incidents = trackers.get(tracker)?.incidents;
      return incidents === undefined
        ? unsupported(tracker)
        : openIncidents(database, { incidents, mount: tracker }, signal);
    },
    filedToday: async (_context, input) => filedOn(database, input),
    file: async (context, tracker, finding) => {
      if (trackers.get(tracker)?.file === undefined) return unsupported(tracker);
      await fileFinding(context, tracker, finding, { projects, logs });
      return ok(undefined);
    },
  };
}

/**
 * Starts the run of each `[[investigate]]` entry's last whole window that has none yet; the trigger key names the window, so a repeat in the same window starts none. An entry of a project with no row, or on a tracker that cannot file findings, is skipped.
 * @param database The worker's database.
 * @param projects The workspace's projects.
 * @param pass The workflows, the release, the time and the trackers that can file findings.
 * @returns How many runs the pass started, as `checked`, or the database failure.
 */
export async function startProjectWindows(
  database: Database,
  projects: readonly Project[],
  pass: WindowPass,
): Promise<Result<{ readonly checked: number }, DatabaseFailure>> {
  const names = projects
    .filter((project) => project.file.investigate.length > 0)
    .map((project) => project.file.project.name);
  if (names.length === 0) return ok({ checked: 0 });
  const rows = await transaction(database, async (open) =>
    ok(
      await open
        .selectFrom('projects')
        .select(['id', 'slug'])
        .where('slug', 'in', names)
        .where('archived_at', 'is', null)
        .execute(),
    ),
  );
  if (!rows.ok) return rows;
  const ids = new Map(rows.value.map((row) => [row.slug, projectId.parse(row.id)]));
  const schedules = projects.flatMap((project): WindowSchedule[] => {
    const id = ids.get(project.file.project.name);
    if (id === undefined) return [];
    return project.file.investigate
      .filter((entry) => pass.filing.has(entry.tracker))
      .map((entry) => ({
        projectId: id,
        workflow: entry.agent ? pass.investigate : pass.file,
        source: entry.source,
        tracker: entry.tracker,
        everyMinutes: entry.every_minutes,
      }));
  });
  const { release, now, budget } = pass;
  const options = { release, now, budget, deadlineSeconds: pollBounds.deadlineSeconds };
  const started = await startWindows(database, schedules, options);
  return started.ok ? ok({ checked: started.value }) : started;
}

/**
 * Starts the windows of every `[[investigate]]` entry each minute until the signal aborts, when this worker runs the window workflows; an entry on a tracker that cannot file findings never starts one.
 * @param database The worker's database.
 * @param projects The workspace's projects.
 * @param options The workflows this worker runs, the release, each run's money cap, the stop signal and every tracker built.
 * @param logger Where passes and failures are logged.
 * @returns Once the signal aborted, or at once on a worker that does not run the window workflows.
 */
export async function windowLoop(
  database: Database,
  projects: readonly Project[],
  options: {
    readonly workflows: readonly Workflow[];
    readonly release: string;
    readonly budget: MicroUsd;
    readonly signal: AbortSignal;
    readonly trackers: ReadonlyMap<string, Tracker>;
  },
  logger: Logger,
): Promise<void> {
  const investigate = options.workflows.find((entry) => entry.name === 'window.investigate');
  const file = options.workflows.find((entry) => entry.name === 'window.file');
  if (investigate === undefined || file === undefined) return;
  const { release, budget, signal } = options;
  const filing = filingTrackers(options.trackers);
  const pass = () =>
    startProjectWindows(database, projects, {
      investigate,
      file,
      release,
      filing,
      budget,
      now: new Date(),
    });
  await watchLoop('window', pass, signal, logger);
}
