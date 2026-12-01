import type { Client, OutputOf, Refusal } from '@edgar/contracts';
import type { DiffLine, Turn } from '@edgar/ui/data-display';
import type { Gate, Happened, Remote, RunPage } from '@edgar/ui/screens';
import { gateOf } from '#web/library/rules/decide';
import { sentenceOf, valueOf } from '#web/library/rules/outcome';
import { pageOf, turnsOf, type RunParts } from '#web/library/rules/run';
import { historyOf, runNameOf, type History } from '#web/library/rules/runs';
import { summaryOf } from '#web/library/rules/summary';

/** How many changed files the run page fetches lines for: the one the Changes tab opens on. Each other file loads its lines when opened, since a live page reloads every second and 20 files a load passed the member's request limit. */
const diffLimit = 1;

/** The approval beside the run page, with what decides it. */
type Approval = {
  readonly gate: Gate;
  readonly happened: readonly Happened[];
  readonly approvalId: string;
  readonly version: number;
};

/** The run page: the run or why it was not found, its version for actions, the panel beside it, and the cursor of the transcript's next page. */
export type RunLoad =
  | {
      readonly kind: 'page';
      readonly run: Remote<RunPage, { readonly reason: 'not-found' }>;
      readonly version: number;
      readonly approval: Approval | undefined;
      /** The ticket's runs, the ticket's name when they did not load, or undefined when the panel is shut. */
      readonly history: History | { readonly unloaded: string } | undefined;
      readonly turnsCursor: string | null;
    }
  | { readonly kind: 'refused'; readonly refusal: Refusal };

/**
 * Reads the parts of a run page besides the run itself, and the open step with its model requests; each part that is refused is left out and its tab marked failed.
 * @param client The client for this request.
 * @param detail The run.
 * @param stepId The step open in the panel, when the address names one.
 * @returns The parts.
 */
async function partsOf(
  client: Client,
  detail: OutputOf<'runsGet'>,
  stepId: string | undefined,
): Promise<RunParts> {
  const runId = detail.runId;
  const [timeline, checks, changes, transcript, screenshots, step] = await Promise.all([
    client.call('runsTimeline', { runId }),
    client.call('runsChecks', { runId }),
    client.call('runsChanges', { runId }),
    client.call('runsTranscript', { runId }),
    client.call('runsScreenshots', { runId }),
    stepId === undefined ? undefined : client.call('runsStep', { runId, stepId }),
  ]);
  const files = changes.ok ? changes.value.files.slice(0, diffLimit) : [];
  const diffs = await Promise.all(
    files.map(async (file) => client.call('runsDiff', { runId, path: file.path })),
  );
  return {
    detail,
    timeline: valueOf(timeline),
    checks: valueOf(checks),
    changes: valueOf(changes),
    diffs: diffs.flatMap((diff) => (diff.ok ? [diff.value] : [])),
    transcript: valueOf(transcript),
    screenshots: valueOf(screenshots),
    step: step === undefined ? undefined : valueOf(step),
    failed: (
      [
        ['timeline', timeline],
        ['checks', checks],
        ['changes', changes],
        ['transcript', transcript],
        ['screenshots', screenshots],
      ] as const
    ).flatMap(([tab, part]) => (part.ok ? [] : [{ tab, refusal: part.error }])),
  };
}

/**
 * Reads every run of the run's ticket, page after page, for the history panel, so its count and total cover them all.
 * @param client The client for this request.
 * @param detail The run.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The panel's data, or the run's name when a page was refused, so the panel says it did not load.
 */
async function historyFor(
  client: Client,
  detail: OutputOf<'runsGet'>,
  now: Date,
  zone: string,
): Promise<History | { readonly unloaded: string }> {
  const runs: OutputOf<'runsList'>['runs'][number][] = [];
  let cursor: string | undefined;
  do {
    const page = await client.call('runsList', { ticket: detail.ticket, cursor, limit: 200 });
    if (!page.ok) return { unloaded: runNameOf(detail) };
    runs.push(...page.value.runs);
    cursor = page.value.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return historyOf(runNameOf(detail), runs, now, zone);
}

/**
 * Reads a run page; a missing run, or a link that is not a run id, loads as not found.
 * @param client The client for this request.
 * @param runId The run id from the address.
 * @param history True when the history panel is open.
 * @param step The step open in the panel, from `?step=`, whose model requests load with the page.
 * @param now The moment the page is drawn.
 * @param zone The zone clocks are shown in.
 * @returns The page, or the refusal that denies it.
 */
export async function loadRun(
  client: Client,
  runId: string,
  history: boolean,
  step: string | undefined,
  now: Date,
  zone: string,
): Promise<RunLoad> {
  const detail = await client.call('runsGet', { runId });
  if (!detail.ok) {
    if (detail.error.code !== 'not_found' && detail.error.code !== 'invalid_input') {
      return { kind: 'refused', refusal: detail.error };
    }
    const run = {
      state: 'loaded',
      result: { ok: false, error: { reason: 'not-found' } },
    } as const;
    return {
      kind: 'page',
      run,
      version: 0,
      approval: undefined,
      history: undefined,
      turnsCursor: null,
    };
  }
  const [parts, ticket] = await Promise.all([
    partsOf(client, detail.value, step),
    history ? historyFor(client, detail.value, now, zone) : undefined,
  ]);
  const approval = detail.value.approval;
  return {
    kind: 'page',
    run: { state: 'loaded', result: { ok: true, value: pageOf(parts, zone) } },
    version: detail.value.version,
    approval:
      approval === null
        ? undefined
        : {
            gate: gateOf(detail.value, approval, parts.changes, parts.checks),
            happened: summaryOf(detail.value, parts.timeline, now, zone).happened,
            approvalId: approval.approvalId,
            version: approval.version,
          },
    history: ticket,
    turnsCursor: parts.transcript?.nextCursor ?? null,
  };
}

/** The next page of a transcript, or the server's sentence when it was refused. */
export type TurnsPage =
  | { readonly ok: true; readonly turns: readonly Turn[]; readonly nextCursor: string | null }
  | { readonly ok: false; readonly message: string };

/** One changed file's lines, or the server's sentence when they were refused. */
export type FileLines =
  | { readonly ok: true; readonly lines: readonly DiffLine[] }
  | { readonly ok: false; readonly message: string };

/**
 * Reads the page of a run's transcript after a cursor.
 * @param client The client for this request.
 * @param runId The run.
 * @param cursor The cursor the page before sent.
 * @param zone The zone clocks are shown in.
 * @returns The turns and the next cursor, or the refusal's sentence.
 */
export async function loadTurns(
  client: Client,
  runId: string,
  cursor: string,
  zone: string,
): Promise<TurnsPage> {
  const page = await client.call('runsTranscript', { runId, cursor });
  if (!page.ok) return { ok: false, message: sentenceOf(page.error) };
  return { ok: true, turns: turnsOf(page.value, zone, runId), nextCursor: page.value.nextCursor };
}

/**
 * Reads the lines of one file a run changed, for a file opened past the ones the page fetched.
 * @param client The client for this request.
 * @param runId The run.
 * @param path The file's path.
 * @returns The lines, or the refusal's sentence.
 */
export async function loadDiff(client: Client, runId: string, path: string): Promise<FileLines> {
  const diff = await client.call('runsDiff', { runId, path });
  return diff.ok
    ? { ok: true, lines: diff.value.lines }
    : { ok: false, message: sentenceOf(diff.error) };
}
