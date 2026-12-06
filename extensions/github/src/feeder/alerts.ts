import {
  err,
  fence,
  findingAuthor,
  feedPosition,
  fixTarget,
  ok,
  placeLabels,
  savedPosition,
  untrusted,
  upstreamId,
  type FeedItem,
  type FeedPosition,
  type Feeder,
  type PollPage,
  type Priority,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { alertsOperation, badAnswer, type Call } from '../client/mapping';
import { rest } from '../client/rest';
import { credentialOf } from '../client/token';
import { dismissAlert } from './dismiss';
import {
  maximumRepositories,
  overlapMilliseconds,
  repositoryPattern,
  type GithubFeedContext,
} from './poll';

/** The alerts asked for in one page. */
export const alertPageSize = 50;

/** The most bytes of an advisory's description an item keeps. */
const descriptionBytes = 16_384;

/** A page cursor GitHub hands back in its Link header; a longer one would push the position past its bound. */
const cursorPattern = /^[A-Za-z0-9+/=_-]{1,100}$/;

const Sweep = z.strictObject({
  repo: z.string().regex(repositoryPattern),
  mark: z.iso.datetime().nullable(),
  top: z.iso.datetime().nullable(),
  after: z.string().regex(cursorPattern).nullable(),
});

type Sweep = z.output<typeof Sweep>;

const Position = z.strictObject({
  turn: z.int().min(0).max(maximumRepositories),
  repos: z.array(Sweep).max(maximumRepositories),
});

type Position = z.output<typeof Position>;

const Alert = z.object({
  number: z.int().min(1),
  state: z.string().max(30),
  updated_at: z.iso.datetime(),
  dependency: z.object({
    package: z.object({ ecosystem: z.string().max(100), name: z.string().max(500) }),
    manifest_path: z.string().max(1000),
  }),
  security_advisory: z.object({
    ghsa_id: z.string().max(100),
    cve_id: z.string().max(100).nullable(),
    summary: z.string().max(4096),
    description: z.string().max(1_048_576),
    severity: z.string().max(30),
  }),
  security_vulnerability: z.object({
    vulnerable_version_range: z.string().max(500),
    first_patched_version: z.object({ identifier: z.string().max(200) }).nullable(),
  }),
});

type Alert = z.output<typeof Alert>;

const Page = z.array(Alert).max(alertPageSize);

/**
 * Reads the cursor of the next page from GitHub's Link header.
 * @param link The Link header, if any.
 * @returns The cursor, null on the last page, or undefined when the next link holds no usable cursor.
 */
function nextCursor(link: string | null): string | null | undefined {
  const next = link?.split(',').find((part) => /;\s*rel="next"/.test(part));
  if (next === undefined) return null;
  const target = /<([^>]+)>/.exec(next)?.[1];
  const after = target === undefined ? null : URL.parse(target)?.searchParams.get('after');
  return after !== null && after !== undefined && cursorPattern.test(after) ? after : undefined;
}

/**
 * Cuts a short vendor field to one line of at most a number of characters.
 * @param text The field.
 * @param most The most characters kept.
 * @returns The line.
 */
function oneLine(text: string, most: number): string {
  return Array.from(text.replace(/\s+/g, ' ').trim()).slice(0, most).join('');
}

/** How soon an alert of each severity GitHub sends wants work, in the engine's neutral words; a severity it may add later names none, so the card stays normal. */
const priorities: ReadonlyMap<string, Priority> = new Map([
  ['critical', 'urgent'],
  ['high', 'high'],
  ['medium', 'normal'],
  ['low', 'low'],
]);

/**
 * Names what one change fixes for an alert: its repository and its package's ecosystem and name, with the first patched version as its fix version when GitHub gives one.
 * @param repo The repository.
 * @param alert The alert.
 * @returns The item's fix targets and fix versions, none when the ecosystem or the name is blank.
 */
function targetOf(repo: string, alert: Alert): Pick<FeedItem, 'targets' | 'fixVersions'> {
  const { ecosystem, name } = alert.dependency.package;
  const target = fixTarget(repo, ecosystem, name);
  if (target === undefined) return {};
  const fixed = alert.security_vulnerability.first_patched_version?.identifier.trim() ?? '';
  return fixed === ''
    ? { targets: [target] }
    : { targets: [target], fixVersions: { [target]: fixed } };
}

/**
 * Maps one Dependabot alert to a feed item: its advisory text untrusted, the description fenced as data, its link built on github.com, a dismissed or fixed alert closed, and a svc: label with the repository's name, so a mount several projects share routes the alert to the project of that name or alias; every alert is a dependency to move, so one change may fix several, its fix target is its repository and its package's ecosystem and name, and its finding is its repository, advisory and manifest, which a newer alert for them shares.
 * It also says whether a fixed version exists, and names the manifest as the place the alert is about.
 * @param repo The repository.
 * @param alert The alert.
 * @returns The feed item, written by `finding:dependabot:<repo>`.
 */
function alertItem(repo: string, alert: Alert): FeedItem {
  const advisory = alert.security_advisory;
  const vulnerable = alert.security_vulnerability;
  const named = oneLine(
    `${alert.dependency.package.ecosystem} ${alert.dependency.package.name}`,
    300,
  );
  const severity = oneLine(advisory.severity, 30);
  const priority = priorities.get(severity.toLowerCase());
  const url = `https://github.com/${repo}/security/dependabot/${alert.number}`;
  const ids = [advisory.ghsa_id, advisory.cve_id ?? ''].filter((id) => id !== '').join(', ');
  const lines = [
    `Dependabot alert ${alert.number} on ${repo}, severity ${severity}.`,
    `Package: ${named}, in ${oneLine(alert.dependency.manifest_path, 300)}.`,
    `Vulnerable versions: ${oneLine(vulnerable.vulnerable_version_range, 200)}.`,
    `First patched version: ${oneLine(vulnerable.first_patched_version?.identifier ?? 'none yet', 100)}.`,
    `Advisory: ${oneLine(ids, 200)}.`,
    `Alert: ${url}`,
    fence(untrusted(advisory.description), `Dependabot advisory ${oneLine(advisory.ghsa_id, 60)}`, {
      maxBytes: descriptionBytes,
    }),
  ];
  return {
    upstreamId: upstreamId.parse(`${repo}/dependabot/${alert.number}`),
    version: alert.updated_at,
    author: { id: `${findingAuthor}dependabot:${repo}`, email: undefined },
    title: untrusted(`Dependabot: ${oneLine(advisory.summary, 200)} (${named})`),
    body: untrusted(lines.join('\n')),
    labels: ['dependabot', severity, ...placeLabels([repo], { places: {} })],
    batch: 'dependencies',
    findings: [`${repo}|${advisory.ghsa_id}|${alert.dependency.manifest_path}`],
    ...targetOf(repo, alert),
    fixable: vulnerable.first_patched_version !== null,
    places: [alert.dependency.manifest_path],
    url,
    state: alert.state === 'open' ? 'open' : 'closed',
    ...(priority === undefined ? {} : { priority }),
  };
}

/**
 * Moves a sweep after one page, newest change first: the sweep ends on the last page or once a page reaches the mark of the sweep before, less the overlap; a finished sweep's newest change becomes the next mark.
 * @param sweep Where this page started.
 * @param alerts The page's alerts.
 * @param after The next page's cursor, null on the last page.
 * @returns The alerts newer than the mark, the next sweep and whether this one is done.
 */
function advance(
  sweep: Sweep,
  alerts: readonly Alert[],
  after: string | null,
): { readonly fresh: readonly Alert[]; readonly next: Sweep; readonly done: boolean } {
  const floor = sweep.mark === null ? -Infinity : Date.parse(sweep.mark) - overlapMilliseconds;
  const fresh = alerts.filter((alert) => Date.parse(alert.updated_at) > floor);
  const stamps = [
    ...alerts.map((alert) => alert.updated_at),
    ...(sweep.top === null ? [] : [sweep.top]),
  ];
  const top = stamps.reduce<string | null>(
    (newest, at) => (newest === null || Date.parse(at) > Date.parse(newest) ? at : newest),
    null,
  );
  const done = after === null || fresh.length < alerts.length;
  const next = done
    ? { repo: sweep.repo, mark: top ?? sweep.mark, top: null, after: null }
    : { ...sweep, top, after };
  return { fresh, next, done };
}

/**
 * Finds a repository's saved sweep, or starts one at its newest alert.
 * @param position The saved position.
 * @param repo The repository.
 * @returns The sweep.
 */
function sweepOf(position: Position, repo: string): Sweep {
  const saved = position.repos.find((sweep) => sweep.repo === repo);
  return saved ?? { repo, mark: null, top: null, after: null };
}

/**
 * Builds the alerts query of one page of a sweep, every state, newest change first.
 * @param sweep The repository's sweep.
 * @returns The path with its query.
 */
function pathOf(sweep: Sweep): string {
  const query = new URLSearchParams({
    sort: 'updated',
    direction: 'desc',
    per_page: String(alertPageSize),
  });
  if (sweep.after !== null) query.set('after', sweep.after);
  return `/repos/${sweep.repo}/dependabot/alerts?${query.toString()}`;
}

/**
 * Reads one page of one repository's Dependabot alerts, visiting the repositories in turn.
 * @param context The options, the token and the fetcher.
 * @param position Where the last page ended.
 * @param signal Cancels the call.
 * @returns The page, complete once the last repository's sweep is done, or the classified failure.
 */
async function pollAlerts(
  context: GithubFeedContext,
  position: FeedPosition | null,
  signal: AbortSignal,
): Promise<Result<PollPage, ProviderError>> {
  const repos = context.options.repos ?? [];
  const at = savedPosition(Position, position, { turn: 0, repos: [] });
  const turn = at.turn % Math.max(repos.length, 1);
  const repo = repos[turn];
  if (repo === undefined)
    return ok({ items: [], next: feedPosition.parse('{"turn":0,"repos":[]}'), complete: true });
  const sweeps = repos.map((name) => sweepOf(at, name));
  const sweep = sweeps[turn] ?? sweepOf(at, repo);
  const call: Call = { operation: alertsOperation, target: repo, read: true };
  const token = credentialOf(context);
  const path = pathOf(sweep);
  const answer = await rest({ ...call, method: 'GET', fetch: context.fetch, token, path }, signal);
  if (!answer.ok) return answer;
  const page = Page.safeParse(answer.value.body);
  if (!page.success) return err(badAnswer(call, page.error.issues));
  const after = nextCursor(answer.value.link);
  if (after === undefined) return err(badAnswer(call, { link: 'the next link has no cursor' }));
  const step = advance(sweep, page.data, after);
  const complete = step.done && turn + 1 === repos.length;
  const next = {
    turn: complete ? 0 : turn + (step.done ? 1 : 0),
    repos: sweeps.map((each, index) => (index === turn ? step.next : each)),
  };
  const items = step.fresh.map((alert) => alertItem(repo, alert));
  return ok({ items, next: feedPosition.parse(JSON.stringify(next)), complete });
}

/**
 * Builds the Dependabot feeder: the alerts of the configured repositories as machine-written work items, newest change first, one page per poll; a dismissed or fixed alert closes its item. On a mount that sets `upstream = true`, it can also dismiss one of its alerts on a person's word, or on proof Edgar checked: as `inaccurate` or `not_used`, and as `tolerable_risk` only for an alert with no patched version.
 * @param context The options, the token and the host's fetcher.
 * @returns The feeder.
 */
export function alertsFeeder(context: GithubFeedContext): Feeder {
  const poll: Feeder['poll'] = (position, signal) => pollAlerts(context, position, signal);
  if (context.options.upstream !== true) return { machine: true, poll };
  return {
    machine: true,
    poll,
    silence: (silence, signal) => dismissAlert(context, silence, signal),
    closesOnProof: ['inaccurate', 'unused', 'accepted'],
  };
}
