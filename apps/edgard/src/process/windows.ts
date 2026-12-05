import {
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
  type Filing,
  type LogSource,
  type MicroUsd,
  type Problem,
  type Result,
  type Tracker,
} from '@edgar/core';
import { sql } from 'kysely';
import { z } from 'zod';
import { transaction, type Database, type DatabaseFailure } from '@edgar/database';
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
 * Reads the incidents a tracker still has open: its open cards that wear the incident label and name an incident in their body, page by page, up to the cap.
 * @param tracker The tracker.
 * @param signal Cancels the reads.
 * @returns The open incidents, or the tracker's failure.
 */
async function openIncidents(
  tracker: Required<Pick<Tracker, 'incidents'>>,
  signal: AbortSignal,
): Promise<Result<readonly OpenIncident[], CallFailure>> {
  const found: OpenIncident[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < openPages && found.length < openCards; page += 1) {
    const query = { label: incidentLabel, cursor, limit: openCards - found.length };
    const listed = await tracker.incidents(query, signal);
    if (!listed.ok) return listed;
    for (const card of listed.value.cards) {
      const fingerprint = markedIncident(card.body);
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

/** What a window run's cards may show: whether the project's first repository is private, the run's log source, if known, and its window. */
interface CardFacts {
  readonly private: boolean;
  readonly source: string | undefined;
  readonly since: string;
  readonly until: string;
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
  return {
    private: project !== undefined && repositoryPrivate(project),
    source: window.success ? window.data.source : undefined,
    since: window.success ? window.data.since : 'unknown',
    until: window.success ? window.data.until : 'unknown',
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

/**
 * Writes the card a new finding files: its title, its text with the source's marker when the source is known and the incident's marker last, the incident label and the source's own label, and the source's team and assignee, assigned to nobody when it names no one.
 * @param finding The finding.
 * @param text What the finding says for people.
 * @param source The run's log source, if known.
 * @param filing How the source files its cards, if it says.
 * @returns The card, as the JSON its file write owes.
 */
function cardOf(
  finding: WindowFinding,
  text: string,
  source: string | undefined,
  filing: Filing | undefined,
): string {
  const markers = [
    ...(source === undefined ? [] : [sourceMarker(source)]),
    incidentMarker(finding.fingerprint),
  ];
  return JSON.stringify({
    title: finding.title,
    body: `${text}\n\n${markers.join('\n')}`,
    labels: filing?.label === undefined ? [incidentLabel] : [incidentLabel, filing.label],
    ...(filing?.team === undefined ? {} : { team: filing.team }),
    ...(filing?.assignee === undefined ? { assign: false } : { assignee: filing.assignee }),
  });
}

/**
 * Queues one finding on a tracker in the step's transaction: a finding seen again becomes a comment on its incident's card, and a new one a new card filed as its source says, keyed by the run and the fingerprint; a card already queued for them is left as it is, so filing it again, as a retried stage does, never queues a second card.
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
  const runId = context.runId;
  const facts = await cardFacts(context, setup.projects);
  if (finding.status === 'seen_again' && finding.incident !== null) {
    const slot = `comment:window-${runId}`;
    const desired = `Seen again. ${findingText(finding, facts)}`;
    await owe(context.transaction, {
      extension: tracker,
      target: finding.incident,
      slot,
      desired,
      runId,
    });
    return;
  }
  const target = `${runId}:${finding.fingerprint}`;
  const owed = await context.transaction
    .selectFrom('owed_writes')
    .select('id')
    .where('extension', '=', tracker)
    .where('target', '=', target)
    .where('slot', '=', 'file')
    .executeTakeFirst();
  if (owed !== undefined) return;
  const filing = facts.source === undefined ? undefined : setup.logs.get(facts.source)?.filing;
  const desired = cardOf(finding, findingText(finding, facts), facts.source, filing);
  await owe(context.transaction, { extension: tracker, target, slot: 'file', desired, runId });
}

/**
 * Counts the new cards the window runs of a log source in a run's project filed on a tracker on the window's day, the day's collector left out: the file writes those runs owe.
 * @param database The worker's database.
 * @param run The run that asks, whose project is counted.
 * @param input The window.
 * @returns The count, or the database failure.
 */
async function filedOn(
  database: Database,
  run: string,
  input: WindowInput,
): Promise<Result<number, DatabaseFailure>> {
  const day = input.until.slice(0, 10);
  const collector = collectorPrint(input.source, day);
  return transaction(database, async (open) => {
    const counted = await sql<{ readonly filed: number }>`
      SELECT count(*)::int AS filed FROM runs r JOIN owed_writes w ON w.run_id = r.id AND w.slot = 'file'
      WHERE r.project_id = (SELECT project_id FROM runs WHERE id = ${run})
        AND r.created_at >= ${`${day}T00:00:00.000Z`}::timestamptz
        AND r.workflow IN ('window.file', 'window.investigate')
        AND r.input->>'source' = ${input.source} AND left(r.input->>'until', 10) = ${day}
        AND w.extension = ${input.tracker} AND w.target <> r.id::text || ':' || ${collector}`.execute(
      open,
    );
    return ok(counted.rows[0]?.filed ?? 0);
  });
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
      return incidents === undefined ? unsupported(tracker) : openIncidents({ incidents }, signal);
    },
    filedToday: async (context, input) => filedOn(database, context.runId, input),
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
