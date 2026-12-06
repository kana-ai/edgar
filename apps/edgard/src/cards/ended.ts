import { ok, runId, type Forge, type PullRequest, type Result } from '@edgar/core';
import {
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import { PullWatch, type LocalContext } from '@edgar/engine';
import { cardWorkflow } from '@edgar/extension-workflows';
import { sql } from 'kysely';
import { z } from 'zod';

/** How long after a run ends its draft nobody was told of is still watched for a person marking it ready. */
export const endedWatchDays = 14;

/** The most such runs one pass reads the forge for. */
const endedPass = 20;

/** Announces a run's pull request from its newest stored state, in the transaction given, once it is ready; true when it was. */
export type EndedAnnounce = (
  context: LocalContext,
  stored: unknown,
  pull: PullRequest,
) => Promise<boolean>;

/** Where a stored state names its pull request. */
const Watched = z.object({
  project: z.object({ mount: z.string(), repository: PullWatch.shape.repository }),
  pull: z.object({ number: z.int().min(1) }),
});

/**
 * One pass over card runs that ended in the last `endedWatchDays` days with a draft nobody was told of, such as when CI stopped or the merge wait timed out, which no merge wait watches any more: each whose pull request a person marked ready on the forge is announced once, under its run's row lock, so two workers never announce one; a run whose opened comment or ready notice was already owed is skipped, and a forge that cannot be read leaves the run for the next pass.
 * @param database The typed database.
 * @param options The mounted forges, the announcement and the stop signal.
 * @returns How many runs were read and announced, or the database failure.
 */
export async function announceEndedDrafts(
  database: Database,
  options: {
    readonly forges: ReadonlyMap<string, Forge>;
    readonly announce: EndedAnnounce;
    readonly signal: AbortSignal;
  },
): Promise<Result<{ readonly checked: number; readonly announced: number }, DatabaseFailure>> {
  const rows = await transaction(database, async (open) => ok(await endedDrafts(open)));
  if (!rows.ok) return rows;
  let announced = 0;
  for (const row of rows.value) {
    const watched = Watched.safeParse(row.input);
    const forge = watched.success ? options.forges.get(watched.data.project.mount) : undefined;
    if (!watched.success || forge === undefined || options.signal.aborted) continue;
    const { repository } = watched.data.project;
    const pull = await forge.pull(repository, watched.data.pull.number, options.signal);
    if (!pull.ok || pull.value.state !== 'open' || pull.value.draft) continue;
    const told = await transaction(database, async (open) => {
      const run = runId.parse(row.id);
      const locked = await endedDrafts(open, run);
      if (locked.length === 0) return ok(false);
      return ok(
        await options.announce(
          { runId: run, step: 'ended', transaction: open },
          row.input,
          pull.value,
        ),
      );
    });
    if (!told.ok) return told;
    if (told.value) announced += 1;
  }
  return ok({ checked: rows.value.length, announced });
}

/**
 * The card runs that ended in the window with their newest stored state still unannounced and no opened comment or ready notice owed, newest first; for one run, its row locked, skipped when another worker holds it.
 * @param open The transaction.
 * @param run One run to lock, or none for the pass.
 * @returns Each run's id and newest stored state.
 */
async function endedDrafts(
  open: DatabaseTransaction,
  run?: string,
): Promise<readonly { readonly id: string; readonly input: unknown }[]> {
  const one = run === undefined ? sql`` : sql`and r.id = ${run}`;
  const lock = run === undefined ? sql`` : sql`for update of r skip locked`;
  const found = await sql<{ id: string; input: unknown }>`
    select r.id, s.input from runs r
    join lateral (
      select input from steps
      where run_id = r.id and input ? 'unannounced'
      order by iteration desc, seq desc limit 1
    ) s on true
    where r.workflow = ${cardWorkflow}
      and r.status in ('succeeded', 'failed', 'cancelled')
      and r.finished_at > now() - make_interval(days => ${endedWatchDays})
      and s.input -> 'unannounced' = 'true'::jsonb
      and not exists (
        select 1 from owed_writes w where w.slot = 'comment:opened:' || r.id::text
      )
      and not exists (
        select 1 from outbox o
        where o.run_id = r.id and o.dedupe_key = r.id::text || ':pulls_ready'
          and o.payload ->> 'draft' is distinct from 'true'
      )
      ${one}
    order by r.finished_at desc
    limit ${endedPass}
    ${lock}`.execute(open);
  return found.rows;
}
