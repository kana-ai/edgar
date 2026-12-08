import {
  err,
  ok,
  problem,
  type CheckRun,
  type CheckVerdict,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { notSent } from '../client/mapping';
import { errors } from '../error';
import { credentialOf } from '../client/token';
import { send, validNames, type GithubForgeContext } from './request';

/** The check-run pages read for one commit before the read gives up rather than report part of them. */
export const maximumCheckPages = 10;

const checkPage = 100;

const Page = z.object({
  total_count: z.int().min(0),
  check_runs: z
    .array(
      z.object({
        id: z.int().min(1),
        name: z.string().max(500),
        status: z.string().max(50),
        conclusion: z.string().max(50).nullable(),
      }),
    )
    .max(checkPage),
});

/** The statuses GitHub documents for a check run that has not finished. */
const pendingStatuses: ReadonlySet<string> = new Set([
  'queued',
  'in_progress',
  'waiting',
  'requested',
  'pending',
]);

type Conclusion =
  | 'success'
  | 'neutral'
  | 'skipped'
  | 'failure'
  | 'timed_out'
  | 'cancelled'
  | 'action_required'
  | 'startup_failure'
  | 'stale';

const conclusions: ReadonlyMap<string, CheckVerdict> = new Map(
  Object.entries({
    success: 'passed',
    neutral: 'skipped',
    skipped: 'skipped',
    failure: 'failed',
    timed_out: 'failed',
    cancelled: 'failed',
    action_required: 'failed',
    startup_failure: 'failed',
    stale: 'failed',
  } as const satisfies Record<Conclusion, CheckVerdict>),
);

/**
 * Maps a check run's status and conclusion to a verdict: neutral and skipped did not run the check's work, so they are skipped, never passed; anything GitHub adds later is unavailable, never passed.
 * @param status The run's status.
 * @param conclusion The run's conclusion, null until it completes.
 * @returns The verdict.
 */
export function verdictOf(status: string, conclusion: string | null): CheckVerdict {
  if (status !== 'completed') return pendingStatuses.has(status) ? 'pending' : 'unavailable';
  return conclusions.get(conclusion ?? '') ?? 'unavailable';
}

/**
 * Reads every check run on a commit, a page of 100 at a time.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param sha The commit.
 * @param signal Cancels the calls.
 * @returns The runs, or the failure; more than `maximumCheckPages` pages is `error_github_checks_incomplete`, never a partial list.
 */
export async function checks(
  context: GithubForgeContext,
  repository: string,
  sha: string,
  signal: AbortSignal,
): Promise<Result<readonly CheckRun[], ProviderError>> {
  const operation = 'checks.list';
  const named = validNames(operation, [
    ['repository', repository],
    ['commit', sha],
  ]);
  if (!named.ok) return named;
  const runs: CheckRun[] = [];
  for (let page = 1; page <= maximumCheckPages; page += 1) {
    const search = new URLSearchParams({ per_page: String(checkPage), page: String(page) });
    const path = `/repos/${repository}/commits/${sha}/check-runs?${search.toString()}`;
    const found = await send(context, { method: 'GET', path, operation, repository }, Page, signal);
    if (!found.ok) return found;
    const listed = found.value.check_runs;
    for (const run of listed)
      runs.push({
        id: String(run.id),
        name: run.name,
        verdict: verdictOf(run.status, run.conclusion),
      });
    if (listed.length < checkPage || runs.length >= found.value.total_count)
      return ok(newest(runs));
  }
  const incomplete = problem(errors, 'error_github_checks_incomplete', { sha });
  return err(notSent(incomplete, { operation, target: repository, read: true }));
}

/** What the App's installation was granted on the two permissions a rerun needs, or `token` for a token, whose grants GitHub does not list. */
interface Grants {
  readonly actions: string;
  readonly checks: string;
}

/**
 * Reads what the App's installation was granted on Actions and Checks.
 * @param context The token and the fetcher.
 * @returns Both grants, `none` for one it lacks, or the failure to read them.
 */
async function grantsOf(context: GithubForgeContext): Promise<Result<Grants, ProviderError>> {
  const grants = credentialOf(context).grants;
  if (grants === undefined) return ok({ actions: 'token', checks: 'token' });
  const listed = await grants();
  if (!listed.ok) return listed;
  return ok({ actions: listed.value.actions ?? 'none', checks: listed.value.checks ?? 'none' });
}

/**
 * Tells whether a grant lets the App write: a write grant, or a token, which GitHub answers for itself.
 * @param grant The grant.
 * @returns Whether a write may be asked.
 */
function writes(grant: string): boolean {
  return grant === 'write' || grant === 'token';
}

/**
 * Builds the refusal of a rerun the App was granted no write for, before any call.
 * @param repository The repository.
 * @param check The check run's id.
 * @param permission The permission it lacks.
 * @returns The denied, unsent failure.
 */
function refused(repository: string, check: string, permission: string): ProviderError {
  const found = problem(errors, 'error_github_rerun_not_permitted', { check, permission });
  return notSent(found, { operation: 'checks.rerequest', target: repository, read: false });
}

const Owner = z.object({ app: z.object({ slug: z.string().max(200) }).nullable() });

/**
 * Keeps the newest run of each check name, as GitHub does when it decides a required check: a run that a newer run of the same name replaced, such as one cancelled when the next push started its workflow again, no longer speaks for the commit. GitHub numbers check runs in the order it creates them.
 * @param runs Every run on the commit.
 * @returns One run per name, in the order the names first appear.
 */
export function newest<T extends CheckRun>(runs: readonly T[]): readonly T[] {
  const byName = new Map<string, T>();
  for (const run of runs) {
    const kept = byName.get(run.name);
    if (kept === undefined || Number(run.id) > Number(kept.id)) byName.set(run.name, run);
  }
  return [...byName.values()];
}

/**
 * Asks GitHub to run a check again on the same commit: a GitHub Actions check through its job, since the Checks API rerequests only the checks of the app that asks, and any other check through the Checks API. It logs the path it took, or `refused`, with the installation's grants on Actions and Checks and the failure's code.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param check The check run's id, which is its job's id for a GitHub Actions check.
 * @param signal Cancels the calls.
 * @returns Nothing, or the failure.
 */
export async function rerun(
  context: GithubForgeContext,
  repository: string,
  check: string,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const named = validNames('checks.rerequest', [
    ['repository', repository],
    ['check run', check],
  ]);
  if (!named.ok) return named;
  const grants = await grantsOf(context);
  if (!grants.ok) return grants;
  const done = (path: string, result: Result<void, ProviderError>) => {
    const code = result.ok ? null : result.error.code;
    context.log?.info('github rerun', { repository, check, path, ...grants.value, code });
    return result;
  };
  if (!writes(grants.value.actions) && !writes(grants.value.checks))
    return done('refused', err(refused(repository, check, 'actions')));
  const owner = await send(
    context,
    {
      method: 'GET',
      path: `/repos/${repository}/check-runs/${check}`,
      operation: 'checks.get',
      repository,
    },
    Owner,
    signal,
  );
  if (!owner.ok) return owner;
  const actions = owner.value.app?.slug === 'github-actions';
  if (!writes(actions ? grants.value.actions : grants.value.checks))
    return done('refused', err(refused(repository, check, actions ? 'actions' : 'checks')));
  const request = actions
    ? { path: `/repos/${repository}/actions/jobs/${check}/rerun`, operation: 'actions.rerun_job' }
    : { path: `/repos/${repository}/check-runs/${check}/rerequest`, operation: 'checks.rerequest' };
  const sent = await send(context, { method: 'POST', ...request, repository }, z.unknown(), signal);
  return done(request.operation, sent.ok ? ok(undefined) : sent);
}

const Run = z.object({
  output: z.object({
    title: z.string().max(1_000).nullable(),
    summary: z.string().max(65_535).nullable(),
    text: z.string().max(65_535).nullable(),
  }),
});

/**
 * Reads what a check run reports about itself: its output's title, summary and text, in that order.
 * shortcut: reads the check run's own output, not the Actions job log, which GitHub serves only through a redirect Edgar never follows; read the job log when the fetcher may follow a redirect to GitHub's log host.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param check The check run's id.
 * @param signal Cancels the call.
 * @returns The text, empty when the run reported none, or the failure.
 */
export async function log(
  context: GithubForgeContext,
  repository: string,
  check: string,
  signal: AbortSignal,
): Promise<Result<string, ProviderError>> {
  const operation = 'checks.get';
  const named = validNames(operation, [
    ['repository', repository],
    ['check run', check],
  ]);
  if (!named.ok) return named;
  const path = `/repos/${repository}/check-runs/${check}`;
  const found = await send(context, { method: 'GET', path, operation, repository }, Run, signal);
  if (!found.ok) return found;
  const { title, summary, text } = found.value.output;
  return ok([title, summary, text].filter((part) => part !== null && part !== '').join('\n\n'));
}
