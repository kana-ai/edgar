import { cardWorkflow, Plan } from '@edgar/extension-workflows';
import type { OutputOf } from '@edgar/contracts';
import { err, ok, problem, type FleetRelease, type Problem, type Result } from '@edgar/core';
import { read, type Database, type DatabaseFailure } from '@edgar/database';
import { DeployHeard, deploySignal, namedCard, namingOf } from '@edgar/engine';
import { sql } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';
import type { Handler, HandlerContext } from '../http/pipeline';
import { canSee } from './projects';

/** One release of the route's answer: a commit first seen running in an environment, and its notes. */
type Release = OutputOf<'releases'>['releases'][number];

/** One card whose pull request merged, as its release notes show it. */
export type MergedCard = Release['notes'][number];

/** What a card's deploy wait heard when its fix went live: the run, the environment, and the fleets with the commits they ran. */
export interface ShippedCard {
  readonly runId: string;
  readonly environment: string;
  readonly fleets: readonly FleetRelease[];
}

/** A release while it is folded: where it runs, its commit, and when it was first deployed, in epoch milliseconds. */
interface Placed {
  readonly key: string;
  readonly environment: string;
  readonly commit: string;
  at: number;
}

/** The names of the card.to-pr waits that hear the forge's word on the pull request: the merge wait, and a held draft's question. */
const mergeSteps = ['merge', 'held'];

/** What the merge wait stores when the pull request merged; only these fields are read. */
const MergeOutput = z.object({
  number: z.int().min(1),
  state: z.literal('merged'),
  url: z.string(),
});

/** The card a card.to-pr run carries; only these fields are read. */
const CardInput = z.object({
  item: z.object({ key: z.string().optional(), url: z.string() }),
});

/** A step output that carries the run's plan. */
const PlanOutput = z.object({ plan: Plan });

/**
 * Names a release by its environment and commit.
 * @param environment The environment.
 * @param commit The commit.
 * @returns The key.
 */
function keyOf(environment: string, commit: string): string {
  return `${environment} ${commit}`;
}

/**
 * Collects each commit seen running, at its first deploy time, and where each card's fix went live: the fleet that took it last.
 * @param shipped The live words of the cards' deploy waits.
 * @returns The releases by key, and each card's release key by environment.
 */
function placed(shipped: readonly ShippedCard[]) {
  const releases = new Map<string, Placed>();
  const homes = new Map<string, Map<string, string>>();
  for (const card of shipped) {
    for (const fleet of card.fleets) {
      const key = keyOf(card.environment, fleet.commit);
      const at = Date.parse(fleet.deployedAt);
      const known = releases.get(key);
      if (known === undefined)
        releases.set(key, { key, environment: card.environment, commit: fleet.commit, at });
      else known.at = Math.min(known.at, at);
    }
    const last = card.fleets.toSorted(
      (left, right) => Date.parse(right.deployedAt) - Date.parse(left.deployedAt),
    )[0];
    if (last === undefined) continue;
    const home = homes.get(card.runId) ?? new Map<string, string>();
    home.set(card.environment, keyOf(card.environment, last.commit));
    homes.set(card.runId, home);
  }
  return { releases, homes };
}

/**
 * Orders a release's notes: breaking changes first, then each by its merge time.
 * @param notes The notes.
 * @returns The ordered notes.
 */
function ordered(notes: readonly MergedCard[]): MergedCard[] {
  return notes.toSorted(
    (left, right) =>
      Number(right.breaking) - Number(left.breaking) ||
      Date.parse(left.mergedAt) - Date.parse(right.mergedAt) ||
      (left.runId < right.runId ? -1 : 1),
  );
}

/**
 * Folds the cards into release notes. A release is a commit the releases capability saw running when a card's fix went live, at its first deploy time. A card goes into the release its fix went live with; a merged card with no live word in an environment, such as one whose wait was overdue, goes into the first release there deployed after its merge, and into none when no release followed it yet.
 * @param shipped The live words of the cards' deploy waits.
 * @param merged The cards whose pull requests merged.
 * @param environment The one environment to keep, or undefined for all.
 * @returns The releases, newest first, each with its notes, breaking changes first.
 */
export function releaseNotes(
  shipped: readonly ShippedCard[],
  merged: readonly MergedCard[],
  environment: string | undefined,
): readonly Release[] {
  const kept = shipped.filter(
    (card) => environment === undefined || card.environment === environment,
  );
  const { releases, homes } = placed(kept);
  const newest = [...releases.values()].toSorted(
    (left, right) => right.at - left.at || (left.commit < right.commit ? -1 : 1),
  );
  const oldest = newest.toReversed();
  const environments = new Set(newest.map((release) => release.environment));
  const notes = new Map<string, MergedCard[]>();
  for (const card of merged) {
    const mergedAt = Date.parse(card.mergedAt);
    for (const where of environments) {
      const key =
        homes.get(card.runId)?.get(where) ??
        oldest.find((release) => release.environment === where && release.at >= mergedAt)?.key;
      if (key !== undefined) notes.set(key, [...(notes.get(key) ?? []), card]);
    }
  }
  return newest.map((release) => ({
    environment: release.environment,
    commit: release.commit,
    deployedAt: new Date(release.at).toISOString(),
    notes: ordered(notes.get(release.key) ?? []),
  }));
}

/**
 * Finds a project the member may see, by its slug.
 * @param database The typed database.
 * @param context Who asks.
 * @param slug The project's slug.
 * @returns The project's id, `error_project_not_found`, or the database failure.
 */
async function projectOf(
  database: Database,
  context: HandlerContext,
  slug: string,
): Promise<Result<string, Problem>> {
  const missing = err(problem(errors, 'error_project_not_found', { project: slug }));
  if (!canSee(context.scope, slug)) return missing;
  const row = await read(database, (reader) =>
    reader.selectFrom('projects').select('id').where('slug', '=', slug).executeTakeFirst(),
  );
  if (!row.ok) return row;
  return row.value === undefined ? missing : ok(row.value.id);
}

/**
 * Reads the latest plan of each run that keeps one.
 * @param database The typed database.
 * @param runs The runs.
 * @returns The plans by run id, or the database failure.
 */
async function plansOf(
  database: Database,
  runs: readonly string[],
): Promise<Result<ReadonlyMap<string, Plan>, DatabaseFailure>> {
  const rows = await read(database, (reader) =>
    sql<{ readonly run_id: string; readonly output: unknown }>`
      SELECT DISTINCT ON (run_id) run_id, output FROM steps
      WHERE run_id = ANY(${[...runs]}::uuid[]) AND output ? 'plan'
      ORDER BY run_id, seq DESC, iteration DESC`.execute(reader),
  );
  if (!rows.ok) return rows;
  const plans = new Map<string, Plan>();
  for (const row of rows.value.rows) {
    const parsed = PlanOutput.safeParse(row.output);
    if (parsed.success) plans.set(row.run_id, parsed.data.plan);
  }
  return ok(plans);
}

/**
 * Builds a merged card's note from its run, its merge and its plan; its card is named as `namedCard` names it, so a machine finding shows the card filed for it, and before that neither key nor link.
 * @param row The run's id, title, input and settings, and the merge wait's output and finish time.
 * @param plan The run's plan, if it kept one.
 * @returns The note, or undefined when the run is not a merged card.
 */
function noteOf(
  row: {
    readonly run_id: string;
    readonly title: string;
    readonly input: unknown;
    readonly settings: unknown;
    readonly output: unknown;
    readonly finished_at: Date | null;
  },
  plan: Plan | undefined,
): MergedCard | undefined {
  const merge = MergeOutput.safeParse(row.output);
  const card = CardInput.safeParse(row.input);
  if (!merge.success || !card.success || row.finished_at === null) return undefined;
  const named = namedCard(namingOf(row.settings, undefined), card.data.item, 'internal');
  return {
    runId: row.run_id,
    why: row.title.slice(0, 500),
    card: { key: named.key?.slice(0, 100) ?? null, url: named.url?.slice(0, 2000) ?? null },
    pull: { number: merge.data.number, url: merge.data.url.slice(0, 2000) },
    mergedAt: row.finished_at.toISOString(),
    changed: plan?.summary ?? null,
    impact: plan === undefined ? null : { risk: plan.risk, reason: plan.riskReason },
    breaking: plan?.breaking ?? false,
    migration: plan?.migration ?? null,
  };
}

/**
 * Reads a project's card.to-pr runs whose pull request merged, each with its plan; the merge time is when the merge wait, or a held draft's question, heard it.
 * @param database The typed database.
 * @param project The project's id.
 * @returns The merged cards, or the database failure.
 */
async function mergedCards(
  database: Database,
  project: string,
): Promise<Result<readonly MergedCard[], DatabaseFailure>> {
  const rows = await read(database, (reader) =>
    reader
      .selectFrom('steps as s')
      .innerJoin('runs as r', 'r.id', 's.run_id')
      .select(['s.run_id', 's.output', 's.finished_at', 'r.title', 'r.input', 'r.settings'])
      .where('r.project_id', '=', project)
      .where('r.workflow', '=', cardWorkflow)
      .where('s.name', 'in', mergeSteps)
      .where('s.status', '=', 'succeeded')
      .where(sql<boolean>`s.output->>'state' = 'merged'`)
      .execute(),
  );
  if (!rows.ok) return rows;
  const plans = await plansOf(
    database,
    rows.value.map((row) => row.run_id),
  );
  if (!plans.ok) return plans;
  return ok(rows.value.flatMap((row) => noteOf(row, plans.value.get(row.run_id)) ?? []));
}

/**
 * Reads the live words the deploy waits of a project's runs heard.
 * @param database The typed database.
 * @param project The project's id.
 * @returns The shipped cards, or the database failure.
 */
async function shippedCards(
  database: Database,
  project: string,
): Promise<Result<readonly ShippedCard[], DatabaseFailure>> {
  const rows = await read(database, (reader) =>
    reader
      .selectFrom('signals as g')
      .innerJoin('runs as r', 'r.id', 'g.run_id')
      .select(['g.run_id', 'g.payload'])
      .where('r.project_id', '=', project)
      .where('g.name', '=', deploySignal)
      .where('g.status', '<>', 'refused')
      .execute(),
  );
  if (!rows.ok) return rows;
  return ok(
    rows.value.flatMap((row) => {
      const heard = DeployHeard.safeParse(row.payload);
      if (!heard.success || heard.data.outcome !== 'live') return [];
      const { environment, fleets } = heard.data;
      return [{ runId: row.run_id, environment, fleets }];
    }),
  );
}

/**
 * Builds the handler that answers a project's release notes, a page of releases at a time, newest first.
 * shortcut: each call reads every merged card and live word of the project and folds them in memory; keep the releases in a table once a project has thousands of merged cards.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createReleases(dependencies: { readonly database: Database }): Handler<'releases'> {
  const { database } = dependencies;
  return async (input, context) => {
    const project = await projectOf(database, context, input.project);
    if (!project.ok) return project;
    const [shipped, merged] = await Promise.all([
      shippedCards(database, project.value),
      mergedCards(database, project.value),
    ]);
    if (!shipped.ok) return shipped;
    if (!merged.ok) return merged;
    const releases = releaseNotes(shipped.value, merged.value, input.environment);
    const start = Number(input.cursor ?? '0');
    const end = start + input.limit;
    return ok({
      releases: releases.slice(start, end),
      nextCursor: releases.length > end ? String(end) : null,
    });
  };
}
