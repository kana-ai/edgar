import type { OutputOf, Refusal, RunState } from '@edgar/contracts';
import { formatCents, formatDuration } from '@edgar/ui/data-display';
import type {
  MetaPart,
  RetryChoice,
  RunAction,
  RunMetric,
  RunPage,
  RunTab,
  StepBlock,
  StepDetail,
} from '@edgar/ui/screens';
import type { LogStage, Turn } from '@edgar/ui/data-display';
import type { TimelineStage } from '@edgar/ui/timeline';
import { clockOf } from './format';
import { refusalCauses } from './outcome';
import { starterOf, ticketOf } from './runs';
import { plainTimeline, shownStateOf, stagesOf, stoppedIndexOf } from './summary';
import { askedBlocksOf, headerStatusOf, heardLabelsOf, waitBlocksOf } from './wait';

/** What the run page is built from; a part that did not load is undefined, and its tab is named in `failed`. */
export type RunParts = {
  readonly detail: OutputOf<'runsGet'>;
  readonly timeline: OutputOf<'runsTimeline'> | undefined;
  readonly checks: OutputOf<'runsChecks'> | undefined;
  readonly changes: OutputOf<'runsChanges'> | undefined;
  readonly diffs: readonly OutputOf<'runsDiff'>[];
  readonly transcript: OutputOf<'runsTranscript'> | undefined;
  /** The images the run kept, such as screenshots of its stack; absent when not read. */
  readonly screenshots?: OutputOf<'runsScreenshots'> | undefined;
  /** The step open in the panel, when the address names one and it loaded. */
  readonly step?: OutputOf<'runsStep'> | undefined;
  /** The tabs whose part was refused, each with its refusal; they offer Try again instead of their empty text. */
  readonly failed?: readonly { readonly tab: RunTab; readonly refusal: Refusal }[] | undefined;
};

/** What the header offers in each state. */
const actionsOf = {
  pending: ['cancel', 'share'],
  claimed: ['stop', 'share'],
  running: ['stop', 'share'],
  waiting: ['stop', 'share'],
  succeeded: ['rerun', 'share'],
  failed: ['retry', 'share'],
  cancelled: ['retry', 'share'],
  parked: ['retry', 'share'],
} as const satisfies Record<RunState, readonly RunAction[]>;

/**
 * Leaves a viewer the run page without the actions the server would refuse them: only Share stays.
 * @param page The run page.
 * @returns The page with Share as its one action and no retry choices.
 */
export function readOnly(page: RunPage): RunPage {
  return { ...page, actions: ['share'], retry: [] };
}

/** The states whose timeline draws the now line. */
const live: readonly RunState[] = ['claimed', 'running', 'waiting'];

/**
 * Adds up the lines and files a run changed.
 * @param changes The changed files, when they loaded.
 * @returns Lines added and removed, and the file count.
 */
export function totalsOf(changes: OutputOf<'runsChanges'> | undefined) {
  const files = changes?.files ?? [];
  return {
    added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0),
    files: files.length,
  };
}

/**
 * Writes the meta line after the ticket: the project, who started it and when, never a trigger key, and the run it retries.
 * @param detail The run.
 * @param zone The zone clocks are shown in.
 * @returns The meta parts.
 */
function metaOf(detail: OutputOf<'runsGet'>, zone: string): readonly MetaPart[] {
  const starter = starterOf(detail);
  const at = clockOf(detail.createdAt, zone);
  const parts: MetaPart[] = [
    detail.project,
    detail.retryOf !== null && starter === 'Retry'
      ? `started at ${at}`
      : `started by ${starter} at ${at}`,
  ];
  if (detail.finishedAt !== null) parts.push(`ended at ${clockOf(detail.finishedAt, zone)}`);
  if (detail.retryOf !== null) {
    parts.push({ text: 'retry of an earlier run', href: `/runs/${detail.retryOf}` });
  }
  if (detail.pullUrl !== undefined) parts.push(pullPartOf(detail.pullUrl));
  return parts;
}

/**
 * Names the pull request a run opened, by its number when its address carries one, as a link that opens in a new tab.
 * @param url The pull request's address.
 * @returns The meta part.
 */
function pullPartOf(url: string): MetaPart {
  const number = /\/pull\/(\d+)/.exec(url)?.[1];
  const text = number === undefined ? 'pull request' : `pull request #${number}`;
  return { text, href: url, external: true };
}

/**
 * Counts which stage a run is at: the one it stopped in, when it failed or was declined, else the server's count.
 * @param detail The run.
 * @param timeline The run's timeline, when it loaded.
 * @returns The stage's number, from 1.
 */
function stageAt(
  detail: OutputOf<'runsGet'>,
  timeline: OutputOf<'runsTimeline'> | undefined,
): number {
  const stopped = stoppedIndexOf(detail, timeline?.stages ?? []);
  return stopped === -1 ? detail.stage.current : stopped + 1;
}

/**
 * Builds the estimated cost metric, against the budget when the run has one.
 * @param detail The run.
 * @returns The metric, or none for a person who may not see costs.
 */
function costOf(detail: OutputOf<'runsGet'>): readonly RunMetric[] {
  if (detail.costCents === null) return [];
  const value = formatCents(detail.costCents);
  return detail.budgetCents === null
    ? [{ label: 'Est. cost', value }]
    : [{ label: 'Est. cost', value, suffix: `of ${formatCents(detail.budgetCents)}` }];
}

/**
 * Builds the metrics row: estimated cost against the budget, time, stage, changes and checks.
 * @param parts What the page is built from.
 * @returns The metrics; the cost only for a person who may see costs, changes and checks only when there are some.
 */
function metricsOf(parts: RunParts): readonly RunMetric[] {
  const { detail, checks } = parts;
  const metrics: RunMetric[] = [
    ...costOf(detail),
    { label: 'Time', value: formatDuration(detail.elapsedSeconds) },
    { label: 'Stage', value: `${stageAt(detail, parts.timeline)} of ${detail.stage.total}` },
  ];
  const totals = totalsOf(parts.changes);
  if (totals.files > 0) metrics.push({ label: 'Changes', changes: totals });
  const total = (checks?.failed.length ?? 0) + (checks?.passed.length ?? 0);
  if (checks !== undefined && total > 0) {
    const value = `${checks.passed.length} of ${total} passed`;
    metrics.push(
      checks.failed.length > 0
        ? { label: 'Checks', value, tone: 'bad' }
        : { label: 'Checks', value },
    );
  }
  return metrics;
}

/**
 * Lists the stages Retry offers, the first failed one first and recommended, then the rest in order.
 * @param stages The timeline's stages.
 * @returns The retry choices.
 */
function retryOf(stages: readonly TimelineStage[]): readonly RetryChoice[] {
  const failed = stages.find((stage) => stage.state === 'failed');
  const choices = stages.map((stage): RetryChoice => ({
    stage: stage.number,
    title: `From ${stage.label}`,
    description:
      stage.number === 1
        ? 'Starts the run over.'
        : `Keeps what stages before ${stage.label} did, and runs it again.`,
    recommended: stage === failed,
  }));
  return [
    ...choices.filter((choice) => choice.recommended),
    ...choices.filter((choice) => !choice.recommended),
  ];
}

/**
 * Says why a failed run failed, why Edgar declined its card, or why a cancelled run stopped, such as a person deciding nothing changes, in the panel of the stage that failed, else of the stage it stopped in, else of the last stage.
 * @param detail The run.
 * @param stages The timeline's stages.
 * @returns The step panels the run page starts with.
 */
function stepsOf(
  detail: OutputOf<'runsGet'>,
  stages: readonly TimelineStage[],
): Readonly<Record<string, StepDetail>> {
  const stage =
    stages.find((row) => row.state === 'failed') ??
    stages[stoppedIndexOf(detail, stages)] ??
    stages.at(-1);
  if (detail.failure === null || stage === undefined) return {};
  const shown = shownStateOf(detail);
  const declined = shown === 'declined';
  const ended = declined || shown === 'cancelled';
  const span = stage.span;
  return {
    [stage.id]: {
      tile: { tone: ended ? 'wait' : 'bad', mark: stage.number },
      title: stage.label,
      sub: `Stage ${stage.number}`,
      status: { state: ended ? shown : 'failed' },
      properties:
        span === undefined
          ? []
          : [
              { label: 'Started', value: `+${formatDuration(span.start)}` },
              { label: 'Took', value: formatDuration(span.end - span.start) },
            ],
      blocks: [
        {
          kind: 'text',
          lead: declined ? 'Why it was declined:' : ended ? 'Why it stopped:' : 'Why it failed:',
          text: detail.failure,
        },
      ],
    },
  };
}

/**
 * Joins the panels' extra blocks by step id, in the order given.
 * @param sources Blocks by step id, each undefined when it has none.
 * @returns The blocks by step id, or undefined when none has any.
 */
function joinedBlocks(...sources: readonly RunPage['blocks'][]): RunPage['blocks'] {
  const joined: Record<string, StepBlock[]> = {};
  for (const source of sources)
    for (const [id, blocks] of Object.entries(source ?? {}))
      joined[id] = [...(joined[id] ?? []), ...blocks];
  return Object.keys(joined).length === 0 ? undefined : joined;
}

/**
 * Puts what the open step produced in its panel: each line as text, then its items as a list.
 * @param step The open step, when it loaded.
 * @returns The blocks by step id, or undefined when it has no summary.
 */
function summariesOf(step: OutputOf<'runsStep'> | undefined): RunPage['blocks'] {
  const summary = step?.summary;
  if (step === undefined || summary === undefined) return undefined;
  const blocks: StepBlock[] = summary.lines.map((text) => ({ kind: 'text', text }));
  if (summary.items !== undefined && summary.items.length > 0)
    blocks.push({ kind: 'list', items: summary.items });
  return { [step.stepId]: blocks };
}

/**
 * Builds the Changes tab: the files and the lines of each diff fetched with the page; a file opened later loads its own.
 * @param parts What the page is built from.
 * @returns The tab's data, or undefined when nothing changed.
 */
function changesOf(parts: RunParts): RunPage['changes'] {
  const files = parts.changes?.files ?? [];
  if (files.length === 0) return undefined;
  return {
    files,
    lines: Object.fromEntries(parts.diffs.map((diff) => [diff.path, diff.lines])),
    note: parts.changes?.truncated === true ? 'The server cut this list at its limit.' : undefined,
  };
}

/** How a tool call ended, in the Transcript tab's words. */
const outcomes = {
  ok: 'ok',
  error: 'failed',
  outcome_unknown: 'unknown',
} as const satisfies Record<
  NonNullable<OutputOf<'runsTranscript'>['turns'][number]['outcome']>,
  NonNullable<Turn['outcome']>
>;

/**
 * Writes how long a tool call ran: milliseconds under a second, tenths under ten seconds, then the run clock.
 * @param ms The milliseconds.
 * @returns "320ms", "1.4s", "12s" or "2m 05s".
 */
export function tookOf(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  return formatDuration(ms / 1000);
}

/**
 * Writes a moment as a 24-hour clock with seconds in a zone, as a job log stamps its lines.
 * @param instant An ISO time.
 * @param zone The IANA zone.
 * @returns The clock, such as "09:05:07".
 */
export function logClockOf(instant: string, zone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(instant));
}

/**
 * Builds the trimmer of a run's checkout folder: an absolute path down to the folder named by the run id goes, so a path reads from the repository's root, and the folder itself reads "."; a path inside a link or after a word is left alone.
 * @param runId The run, whose checkout folder is named by its id.
 * @returns The trimmer of a text.
 */
export function rootTrimmer(runId: string): (text: string) => string {
  const id = runId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const root = new RegExp(
    `(?<![\\w:/.~-])(?:/[^/\\s'"\`]+)*/${id}(?:/|(?=$|[\\s'"\`:;,)\\]]))`,
    'g',
  );
  return (text) => text.replace(root, (path) => (path.endsWith('/') ? '' : '.'));
}

/**
 * Maps one page of turns, with each turn's time as a clock with seconds in the zone, how each tool call ended, how long it ran and what it worked on, and paths read from the repository's root.
 * @param transcript The page.
 * @param zone The zone clocks are shown in.
 * @param runId The run, whose checkout folder is trimmed from paths.
 * @returns The turns.
 */
export function turnsOf(
  transcript: OutputOf<'runsTranscript'>,
  zone: string,
  runId: string,
): readonly Turn[] {
  const trim = rootTrimmer(runId);
  return transcript.turns.map((turn) => ({
    id: turn.id,
    kind: turn.kind,
    who: turn.who,
    stage: turn.stage,
    text: trim(turn.text),
    time: logClockOf(turn.at, zone),
    outcome: turn.outcome === undefined ? undefined : outcomes[turn.outcome],
    took: turn.durationMs === undefined ? undefined : tookOf(turn.durationMs),
    summary: turn.summary === undefined ? undefined : trim(turn.summary),
  }));
}

/** How far a step got, as the log's stage header shows it. */
const stepStates = {
  done: 'succeeded',
  live: 'running',
  failed: 'failed',
  waiting: 'waiting',
  stopped: 'cancelled',
  todo: 'pending',
} as const satisfies Record<
  OutputOf<'runsTimeline'>['stages'][number]['steps'][number]['state'],
  LogStage['state']
>;

/**
 * Says what the log knows of each step its turns name: the name to show, how far it got and how long it took.
 * @param sent The timeline as the server sent it, whose step names the turns carry.
 * @param plain The same timeline in plain words.
 * @returns The stages by the step name the turns carry.
 */
export function logStagesOf(
  sent: OutputOf<'runsTimeline'> | undefined,
  plain: OutputOf<'runsTimeline'> | undefined,
): Readonly<Record<string, LogStage>> {
  return Object.fromEntries(
    (sent?.stages ?? []).flatMap((stage, i) =>
      stage.steps.map((step, j): [string, LogStage] => [
        step.label,
        {
          label: plain?.stages[i]?.steps[j]?.label ?? step.label,
          state: stepStates[step.state],
          took:
            step.span === undefined ? undefined : tookOf((step.span.end - step.span.start) * 1000),
        },
      ]),
    ),
  );
}

/**
 * Builds the Transcript tab from its first page and the run's steps; later pages load in the background from its cursor.
 * @param transcript The first page, when it loaded.
 * @param zone The zone clocks are shown in.
 * @param runId The run, whose checkout folder is trimmed from paths.
 * @param sent The timeline as the server sent it.
 * @param plain The same timeline in plain words.
 * @returns The tab's data, or undefined when there are no turns.
 */
function transcriptOf(
  transcript: OutputOf<'runsTranscript'> | undefined,
  zone: string,
  runId: string,
  sent: OutputOf<'runsTimeline'> | undefined,
  plain: OutputOf<'runsTimeline'> | undefined,
): RunPage['transcript'] {
  if (transcript === undefined || transcript.turns.length === 0) return undefined;
  return { turns: turnsOf(transcript, zone, runId), stages: logStagesOf(sent, plain) };
}

/** A page of turns read after the first: the cursor it was read from, its turns, and the cursor after it. */
export type TurnsRead = {
  readonly cursor: string;
  readonly turns: readonly Turn[];
  readonly next: string | null;
};

/** What reading a page gives back: its turns and the next cursor, or the refusal's sentence. */
type PageLoad = (
  cursor: string,
) => Promise<
  | { readonly ok: true; readonly turns: readonly Turn[]; readonly nextCursor: string | null }
  | { readonly ok: false; readonly message: string }
>;

/**
 * Says where to read next: after the last page read while it has a next cursor; again from the last page's own cursor once the transcript was complete, for the turns a live run added since; else from the first page's cursor.
 * @param pages The pages read so far.
 * @param first The cursor the first page sent.
 * @returns The cursor to read from, or null when nothing is left.
 */
export function readFrom(pages: readonly TurnsRead[], first: string | null): string | null {
  const last = pages.at(-1);
  return last === undefined ? first : (last.next ?? last.cursor);
}

/**
 * Adds a page read: one read again from the same cursor replaces it and the pages after it, else it goes at the end.
 * @param pages The pages read so far.
 * @param page The page just read.
 * @returns The pages.
 */
export function withPage(pages: readonly TurnsRead[], page: TurnsRead): readonly TurnsRead[] {
  const at = pages.findIndex((read) => read.cursor === page.cursor);
  return at === -1 ? [...pages, page] : [...pages.slice(0, at), page];
}

/**
 * Puts the first page and the pages read after it in order, each turn once, so a line already shown never moves.
 * @param first The first page's turns.
 * @param pages The pages read after it.
 * @returns Every turn, oldest first.
 */
export function allTurns(first: readonly Turn[], pages: readonly TurnsRead[]): readonly Turn[] {
  const seen = new Set(first.map((turn) => turn.id));
  const turns = [...first];
  for (const turn of pages.flatMap((page) => page.turns)) {
    if (seen.has(turn.id)) continue;
    seen.add(turn.id);
    turns.push(turn);
  }
  return turns;
}

/**
 * Reads pages one after another from a cursor until the transcript ends, handing each over as it lands.
 * @param load Reads the page after a cursor.
 * @param from The cursor to start from.
 * @param onPage Told each page read.
 * @param stopped Says whether the reader was stopped, e.g. by a newer refresh; a stopped reader hands nothing more.
 * @returns The refusal's sentence when a page was refused, else undefined.
 */
export async function readPages(
  load: PageLoad,
  from: string,
  onPage: (page: TurnsRead) => void,
  stopped: () => boolean,
): Promise<string | undefined> {
  let cursor: string | null = from;
  while (cursor !== null && !stopped()) {
    const page = await load(cursor);
    if (stopped()) return undefined;
    if (!page.ok) return page.message;
    onPage({ cursor, turns: page.turns, next: page.nextCursor });
    cursor = page.nextCursor;
  }
  return undefined;
}

/**
 * Lists the model requests of the open step, each time a clock in the zone; a step that is not an agent's and made none shows no Requests section.
 * @param step The open step, when it loaded.
 * @param zone The zone clocks are shown in.
 * @returns The requests by step id, or undefined for none to show.
 */
export function requestsOf(
  step: OutputOf<'runsStep'> | undefined,
  zone: string,
): RunPage['requests'] {
  const requests = step?.requests;
  if (step === undefined || requests === undefined) return undefined;
  if (step.kind !== 'agent' && requests.length === 0) return undefined;
  return {
    [step.stepId]: requests.map((request) => ({
      time: clockOf(request.at, zone),
      model: request.model,
      tokens: request.tokens,
      costMicroUsd: request.costMicroUsd ?? undefined,
      complete: request.complete,
      paidBy: request.paidBy,
    })),
  };
}

/**
 * Shows the end of each failed check's output a refused verify kept, one well each, under the open step's panel.
 * @param step The open step, when it loaded.
 * @returns The blocks by step id, or undefined when it kept none.
 */
export function outputBlocksOf(step: OutputOf<'runsStep'> | undefined): RunPage['blocks'] {
  const outputs = step?.outputs;
  if (step === undefined || outputs === undefined || outputs.length === 0) return undefined;
  return {
    [step.stepId]: outputs.map((output): StepBlock => ({
      kind: 'well',
      label: `Last lines of ${output.check}`,
      lines: output.tail.split('\n').map((text) => ({ text })),
      copy: true,
      end: true,
    })),
  };
}

/**
 * Builds the Checks tab: each verdict, each listed check with no result as not run, or that the project lists none.
 * @param checks The run's checks, when they loaded.
 * @returns The tab's data, or undefined when there is nothing to say yet.
 */
function checksOf(checks: OutputOf<'runsChecks'> | undefined): RunPage['checks'] {
  if (checks === undefined) return undefined;
  const { failed, passed, listed } = checks;
  if (listed === false) return { failed, passed, listed };
  const notRun = (checks.notRun ?? []).map((check) => ({ ...check, durationSeconds: 0 }));
  if (failed.length + passed.length + notRun.length === 0) return undefined;
  return { failed, passed, notRun };
}

/**
 * Counts what the Changes, Checks and Screenshots tabs hold, for after their names.
 * @param parts What the page is built from.
 * @returns The counts; a tab with nothing has none.
 */
function countsOf(parts: RunParts): RunPage['counts'] {
  const files = parts.changes?.files.length ?? 0;
  const failed = parts.checks?.failed.length ?? 0;
  const passed = parts.checks?.passed.length ?? 0;
  const images = parts.screenshots?.images.length ?? 0;
  return {
    changes: files === 0 ? undefined : String(files),
    checks: failed > 0 ? `${failed} failed` : passed > 0 ? `${passed} passed` : undefined,
    screenshots: images === 0 ? undefined : String(images),
  };
}

/**
 * Lists the images the run kept, each by the words it was shown with and the address `/pub/` serves it at, beside the console behind the same proxy.
 * @param screenshots The images, when they loaded.
 * @returns The images, or undefined when there are none.
 */
function screenshotsOf(
  screenshots: OutputOf<'runsScreenshots'> | undefined,
): RunPage['screenshots'] {
  const images = screenshots?.images ?? [];
  if (images.length === 0) return undefined;
  return images.map((image) => ({ name: image.name, src: `/pub/${image.publicName}` }));
}

/**
 * Lists what was written beside the images the run kept.
 * @param screenshots The images and the lines, when they loaded.
 * @returns The lines, or undefined when there are none.
 */
function notesOf(screenshots: OutputOf<'runsScreenshots'> | undefined): RunPage['screenshotNotes'] {
  const notes = screenshots?.notes ?? [];
  return notes.length === 0 ? undefined : notes;
}

/**
 * Maps a run and its parts to the run page; a card.to-pr run's steps read in plain words, and stages as the server labels them.
 * @param parts What the page is built from.
 * @param zone The zone clocks are shown in.
 * @returns The run page.
 */
export function pageOf(parts: RunParts, zone: string): RunPage {
  const { detail } = parts;
  const timeline = plainTimeline(
    detail.workflow,
    parts.timeline,
    heardLabelsOf(detail, parts.timeline, zone),
  );
  const stages = timeline?.stages ?? [];
  return {
    id: detail.runId,
    ticket: ticketOf(detail).label,
    ticketHref: ticketOf(detail).href,
    title: detail.title,
    status: headerStatusOf(detail, parts.timeline),
    meta: metaOf(detail, zone),
    metrics: metricsOf(parts),
    actions: actionsOf[detail.state],
    retry: retryOf(stages),
    stopNote: 'Stop ends this run. What it already finished stays as it is.',
    stages,
    now: live.includes(detail.state) ? timeline?.now : undefined,
    steps: stepsOf(detail, stages),
    requests: requestsOf(parts.step, zone),
    blocks: joinedBlocks(
      waitBlocksOf(detail, stages),
      askedBlocksOf(detail, zone),
      summariesOf(parts.step),
      outputBlocksOf(parts.step),
    ),
    counts: countsOf(parts),
    changes: changesOf(parts),
    checks: checksOf(parts.checks),
    screenshots: screenshotsOf(parts.screenshots),
    screenshotNotes: notesOf(parts.screenshots),
    transcript: transcriptOf(parts.transcript, zone, detail.runId, parts.timeline, timeline),
    failed: parts.failed?.map(({ tab, refusal }) => ({ tab, cause: refusalCauses[refusal.code] })),
    queue:
      detail.state === 'pending'
        ? {
            lead: 'Queued.',
            text: 'It starts when a worker is free.',
            stages: stagesOf(detail, timeline),
          }
        : undefined,
  };
}
