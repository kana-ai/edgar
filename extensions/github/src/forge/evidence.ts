import {
  fromPromise,
  ok,
  type CheckEvidence,
  type CheckVerdict,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { parsedRest } from '../client/rest';
import { credentialOf } from '../client/token';
import { newest, verdictOf } from './checks';
import { send, validNames, type GithubForgeContext } from './request';

/** The check runs one read gathers evidence for, newest of each name first; GitHub's first page. */
const checkPage = 100;

/** The most job logs one read fetches. */
const maximumLogs = 6;

/** The most checks one read reports, and reads annotations for, which is what a reader keeps. */
const maximumChecks = 40;

/** Where a GitHub Actions check is defined in its repository: its workflow files and the local actions they use, which a change can edit to make the check print anything. */
const actionsDefinitions: readonly string[] = ['.github/workflows/', '.github/actions/'];

/** The characters kept from the end of a job's log. */
export const logTail = 6000;

/** The characters kept of a check's own report. */
const reportLimit = 2000;

/** The annotations read for one check. */
const annotationLimit = 20;

/** The bytes of a job's log read before the read gives up on it. */
const logBytes = 32 * 1024 * 1024;

/** How long the download of one job's log may take. */
const logMilliseconds = 20_000;

/** The hosts GitHub sends a job's log from, one label under each; a log anywhere else is not read. */
export const logHosts: readonly string[] = [
  '*.blob.core.windows.net',
  '*.actions.githubusercontent.com',
];

/** A check name that says it runs tests, whose job's log is worth reading. */
const testName =
  /(?:^|[^a-z])(tests?|jest|vitest|pytest|mocha|spec|unit|e2e|integration)(?:[^a-z]|$)/i;

/** GitHub's page of the check runs on a commit, with each run's app and its own report. */
const Page = z.object({
  check_runs: z
    .array(
      z.object({
        id: z.int().min(1),
        name: z.string().max(500),
        status: z.string().max(50),
        conclusion: z.string().max(50).nullable(),
        app: z.object({ slug: z.string().max(200) }).nullable(),
        output: z.object({
          title: z.string().max(1_000).nullable(),
          summary: z.string().max(65_535).nullable(),
          annotations_count: z.int().min(0),
        }),
      }),
    )
    .max(checkPage),
});

/** A check run as the page lists it, with its id as text and its verdict. */
type Run = Omit<z.infer<typeof Page>['check_runs'][number], 'id'> & {
  readonly id: string;
  readonly verdict: CheckVerdict;
};

/** GitHub's annotations of one check run, the first page. */
const Annotations = z
  .array(
    z.object({
      path: z.string().max(1_000),
      start_line: z.int().nullable(),
      annotation_level: z.string().max(20).nullable(),
      message: z.string().max(65_535).nullable(),
    }),
  )
  .max(annotationLimit);

/**
 * Reads what CI reported on exactly one commit: each check's newest run with its report, its annotations and, for an Actions job whose name says it runs tests, the end of its log; a part that cannot be read is left empty, so only the list itself can fail.
 * shortcut: reads the first 100 check runs and at most 6 logs, picked by name; read more pages when a repository runs more checks, and pick logs by what the job ran when GitHub says it.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param sha The commit.
 * @param signal Cancels the calls.
 * @returns One entry per check name, or the failure of the list.
 */
export async function evidence(
  context: GithubForgeContext,
  repository: string,
  sha: string,
  signal: AbortSignal,
): Promise<Result<readonly CheckEvidence[], ProviderError>> {
  const operation = 'checks.list';
  const named = validNames(operation, [
    ['repository', repository],
    ['commit', sha],
  ]);
  if (!named.ok) return named;
  const search = new URLSearchParams({ per_page: String(checkPage) });
  const path = `/repos/${repository}/commits/${sha}/check-runs?${search.toString()}`;
  const found = await send(context, { method: 'GET', path, operation, repository }, Page, signal);
  if (!found.ok) return found;
  const runs = kept(
    newest(
      found.value.check_runs.map((run): Run => ({
        ...run,
        id: String(run.id),
        verdict: verdictOf(run.status, run.conclusion),
      })),
    ),
  );
  const logged = new Set(
    runs
      .filter(readsLog)
      .slice(0, maximumLogs)
      .map((run) => run.id),
  );
  const entries: CheckEvidence[] = [];
  for (const run of runs) {
    const annotations = await annotationsOf(context, repository, run, signal);
    const log = logged.has(run.id) ? await jobLog(context, repository, run.id, signal) : null;
    const definedBy = run.app?.slug === 'github-actions' ? actionsDefinitions : [];
    const report = reportOf(run);
    entries.push({ name: run.name, verdict: run.verdict, report, annotations, log, definedBy });
  }
  return ok(entries);
}

/**
 * The checks one read reports: those whose log is read first, then failing ones, then the rest, at most `maximumChecks`, so annotations are read only for checks a reader keeps.
 * @param runs Each check's newest run.
 * @returns The runs kept, in that order.
 */
function kept(runs: readonly Run[]): readonly Run[] {
  const rank = (run: Run) => (readsLog(run) ? 0 : run.verdict === 'failed' ? 1 : 2);
  return [...runs].sort((left, right) => rank(left) - rank(right)).slice(0, maximumChecks);
}

/**
 * Tells whether a check's log is read: a finished GitHub Actions job whose name says it runs tests.
 * @param run The check run.
 * @returns True to read its log.
 */
function readsLog(run: Run): boolean {
  return run.app?.slug === 'github-actions' && run.verdict !== 'pending' && testName.test(run.name);
}

/**
 * A check's own report: its output's title and summary, cut to the limit.
 * @param run The check run.
 * @returns The report, empty when it wrote none.
 */
function reportOf(run: Run): string {
  const { title, summary } = run.output;
  const text = [title, summary].filter((part) => part !== null && part !== '').join('\n\n');
  return text.slice(0, reportLimit);
}

/**
 * Reads a check's annotations as `path:line: level: message` lines, none when it has none or they cannot be read.
 * @param context The token and the fetcher.
 * @param repository The repository.
 * @param run The check run.
 * @param signal Cancels the call.
 * @returns The lines.
 */
async function annotationsOf(
  context: GithubForgeContext,
  repository: string,
  run: Run,
  signal: AbortSignal,
): Promise<readonly string[]> {
  if (run.output.annotations_count === 0) return [];
  const path = `/repos/${repository}/check-runs/${run.id}/annotations?per_page=${annotationLimit}`;
  const operation = 'checks.annotations';
  const found = await send(
    context,
    { method: 'GET', path, operation, repository },
    Annotations,
    signal,
  );
  if (!found.ok) return [];
  return found.value.map((note) => {
    const line = note.start_line === null ? '' : `:${note.start_line}`;
    const message = (note.message ?? '').slice(0, 500);
    return `${note.path}${line}: ${note.annotation_level ?? 'notice'}: ${message}`;
  });
}

/**
 * Reads the end of a GitHub Actions job's log: GitHub answers with where to download it, which is read only on GitHub's log hosts, with no token, and only its last characters are kept.
 * @param context The token and the fetcher.
 * @param repository The repository.
 * @param job The job's id, which is its check run's id.
 * @param signal Cancels the calls.
 * @returns The log's end, or null when it cannot be read.
 */
async function jobLog(
  context: GithubForgeContext,
  repository: string,
  job: string,
  signal: AbortSignal,
): Promise<string | null> {
  const operation = 'actions.job_logs';
  if (!validNames(operation, [['check run', job]]).ok) return null;
  const where = await parsedRest(
    {
      method: 'GET',
      path: `/repos/${repository}/actions/jobs/${job}/logs`,
      operation,
      fetch: context.fetch,
      token: credentialOf(context),
      target: repository,
      redirect: true,
    },
    z.string().max(4_000),
    signal,
  );
  const url = where.ok ? URL.parse(where.value) : null;
  if (url === null || url.protocol !== 'https:' || !onLogHost(url.host)) return null;
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(logMilliseconds)]);
  const sent = await fromPromise(
    () => context.fetch(url.href, { method: 'GET', redirect: 'manual', signal: timeout }),
    () => null,
  );
  if (!sent.ok || sent.value.status !== 200 || sent.value.body === null) return null;
  return tailOf(sent.value.body);
}

/**
 * Tells whether a host is one GitHub sends logs from.
 * @param host The URL's host.
 * @returns True for a log host.
 */
function onLogHost(host: string): boolean {
  const dot = host.indexOf('.');
  return dot > 0 && logHosts.includes(`*${host.slice(dot)}`);
}

/**
 * Reads a log's body and keeps its last characters, giving up past the byte limit; the kept bytes start on a whole UTF-8 character, so no character is cut.
 * @param body The body.
 * @returns The end of the log, or null when it is too big or the read broke off.
 */
async function tailOf(body: ReadableStream<Uint8Array>): Promise<string | null> {
  const read = await fromPromise(
    async () => {
      const reader = body.getReader();
      const kept: Uint8Array[] = [];
      let size = 0;
      let total = 0;
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        total += next.value.byteLength;
        if (total > logBytes) {
          await reader.cancel();
          return null;
        }
        kept.push(next.value);
        size += next.value.byteLength;
        while (kept.length > 1 && size - (kept[0]?.byteLength ?? 0) >= logTail * 4)
          size -= kept.shift()?.byteLength ?? 0;
      }
      const bytes = Buffer.concat(kept).subarray(-logTail * 4);
      return wholeTail(bytes.subarray(firstWhole(bytes)).toString('utf8'));
    },
    () => null,
  );
  return read.ok ? read.value : null;
}

/**
 * Finds where the first whole UTF-8 character of some bytes begins, past the continuation bytes of one cut before them.
 * @param bytes The bytes.
 * @returns The index.
 */
function firstWhole(bytes: Uint8Array): number {
  let start = 0;
  while (start < Math.min(3, bytes.length) && ((bytes[start] ?? 0) & 0xc0) === 0x80) start += 1;
  return start;
}

/**
 * Keeps the last characters of a text without starting on the second half of a character JavaScript stores as two.
 * @param text The text.
 * @returns Its end, at most `logTail` long.
 */
function wholeTail(text: string): string {
  const tail = text.slice(-logTail);
  const first = tail.charCodeAt(0);
  return first >= 0xdc00 && first <= 0xdfff ? tail.slice(1) : tail;
}
