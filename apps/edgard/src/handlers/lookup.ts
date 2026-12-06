import { WebLink } from '@edgar/contracts';
import { ok, type Result } from '@edgar/core';
import { read, type Database, type DatabaseFailure, type JsonValue } from '@edgar/database';
import { namedCard, namingOf, pullSignal } from '@edgar/engine';
import { sql } from 'kysely';
import type { Visible } from './projects';
import { cardKey, sourcePattern } from './format';
import { type CardFacts, type PullEnd, PullEndWord, type RunFacts, type RunRecord } from './record';
import { pullUrlOf } from './view';

/** What the runs of a page share with the other runs of their tickets: cards and the source of the first run by project and ticket, revision numbers by run id, and when the newest revision of each ticket was created. */
interface TicketFacts {
  readonly cards: ReadonlyMap<string, CardFacts>;
  readonly origins: ReadonlyMap<string, string>;
  readonly revisions: ReadonlyMap<string, number>;
  readonly newest: ReadonlyMap<string, Date>;
}

/**
 * Reads what the tickets of some runs share with their other runs: the card of the newest one that stored a key, by the key and page `namedCard` lets it show, the place of each revision among its ticket's revisions, and when its newest revision was created.
 * @param reader The typed database.
 * @param runs The runs.
 * @returns The cards and newest revisions by project and ticket, and the revision numbers by run id.
 */
async function ticketsOf(reader: Database, runs: readonly RunRecord[]): Promise<TicketFacts> {
  const tickets = [...new Set(runs.flatMap((run) => run.ticket ?? []))];
  if (tickets.length === 0)
    return { cards: new Map(), origins: new Map(), revisions: new Map(), newest: new Map() };
  const projects = [...new Set(runs.map((run) => run.project_id))];
  const cards = await reader
    .selectFrom('runs')
    .distinctOn(['project_id', 'ticket'])
    .select(['project_id', 'ticket'])
    .select([
      'settings',
      sql<string | null>`runs.input #>> '{item,key}'`.as('item_key'),
      sql<string | null>`runs.input #>> '{item,url}'`.as('url'),
    ])
    .where('project_id', 'in', projects)
    .where('ticket', 'in', tickets)
    .where(sql<boolean>`${cardKey} is not null`)
    .orderBy('project_id')
    .orderBy('ticket')
    .orderBy('created_at', 'desc')
    .execute();
  const revisions = await reader
    .selectFrom('runs')
    .select(['id', 'project_id', 'ticket', 'created_at'])
    .select(
      sql<number>`(row_number() over (partition by project_id, ticket order by created_at, id))::int`.as(
        'revision',
      ),
    )
    .where('project_id', 'in', projects)
    .where('ticket', 'in', tickets)
    .where('trigger_key', 'like', 'revise:%')
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  return {
    cards: new Map(
      cards.flatMap((card) => {
        const named = cardOf(card);
        return named === undefined ? [] : [[`${card.project_id} ${card.ticket}`, named] as const];
      }),
    ),
    origins: await originsOf(reader, projects, tickets),
    revisions: new Map(revisions.map((row) => [row.id, row.revision])),
    newest: new Map(revisions.map((row) => [`${row.project_id} ${row.ticket}`, row.created_at])),
  };
}

/**
 * Reads what started the first run of each ticket, so a retry is named by the source it repeats.
 * @param reader The typed database.
 * @param projects The projects of the runs.
 * @param tickets The tickets of the runs.
 * @returns The first word of the trigger key of each ticket's first run, by project and ticket.
 */
async function originsOf(
  reader: Database,
  projects: readonly string[],
  tickets: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const firsts = await reader
    .selectFrom('runs')
    .distinctOn(['project_id', 'ticket'])
    .select(['project_id', 'ticket', 'trigger_key'])
    .where('project_id', 'in', projects)
    .where('ticket', 'in', tickets)
    .orderBy('project_id')
    .orderBy('ticket')
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  return new Map(
    firsts.flatMap((row) => {
      const source = sourcePattern.exec(row.trigger_key)?.[1];
      return source === undefined ? [] : [[`${row.project_id} ${row.ticket}`, source] as const];
    }),
  );
}

/**
 * Builds a card from the key and page `namedCard` lets a run's card show for text kept inside, the filed card's for a machine-written item and none before it is filed, keeping the page only when it is an https address.
 * @param card The run's settings and its item's own key and page.
 * @returns The card, or undefined when it may show no key.
 */
function cardOf(card: {
  readonly settings: JsonValue;
  readonly item_key: string | null;
  readonly url: string | null;
}): CardFacts | undefined {
  const named = namedCard(
    namingOf(card.settings, undefined),
    { key: card.item_key ?? undefined, url: card.url ?? undefined },
    'internal',
  );
  if (named.key === undefined) return undefined;
  const url = WebLink.safeParse(named.url);
  return url.success ? { key: named.key, url: url.data } : { key: named.key };
}

/** The pull requests some runs opened, and what became of them, by run id. */
interface PullFacts {
  readonly urls: ReadonlyMap<string, string>;
  readonly ends: ReadonlyMap<string, PullEnd>;
}

/** The most runs a retry's pull request is looked for back along what it retries. */
const retryDepth = 20;

/**
 * Reads, for each run, the latest step whose output names a pull request, newest first and stopping at the first, so a list page never reads every step, as a draft step and every step after it do and as a revision's steps do from the first, or the last step that handed a review on, of the run itself or, when it has none, of the nearest run it retries, in one query.
 * @param reader The typed database.
 * @param runIds The runs' ids.
 * @returns Each run's output that names its pull request, by run id.
 */
async function draftsOf(reader: Database, runIds: readonly string[]) {
  const found = await sql<{ run_id: string; output: JsonValue }>`
    WITH RECURSIVE chain (run_id, ancestor, depth) AS (
      SELECT id, id, 0 FROM runs WHERE id IN (${sql.join(runIds)})
      UNION ALL
      SELECT chain.run_id, runs.retry_of, chain.depth + 1
      FROM chain JOIN runs ON runs.id = chain.ancestor
      WHERE runs.retry_of IS NOT NULL AND chain.depth < ${retryDepth}
    )
    SELECT DISTINCT ON (chain.run_id) chain.run_id::text AS run_id, latest.output
    FROM chain CROSS JOIN LATERAL (
      SELECT steps.output FROM steps
      WHERE steps.run_id = chain.ancestor AND steps.output IS NOT NULL
        AND (steps.output -> 'pull' ->> 'url' IS NOT NULL
          OR (steps.name = 'ended' AND steps.output -> 'handed' IS NOT NULL))
      ORDER BY steps.seq DESC
      LIMIT 1
    ) AS latest
    ORDER BY chain.run_id, chain.depth`.execute(reader);
  return found.rows;
}

/**
 * Reads the pull requests some runs opened or pushed to, from each one's latest step whose output names one, or for a retry that drafted none from the nearest run it retries, and what the newest merged or closed signal of each says became of it.
 * @param reader The typed database.
 * @param runIds The runs' ids.
 * @returns The addresses and ends by run id.
 */
async function pullsOf(reader: Database, runIds: readonly string[]): Promise<PullFacts> {
  if (runIds.length === 0) return { urls: new Map(), ends: new Map() };
  const drafts = await draftsOf(reader, runIds);
  const signals = await reader
    .selectFrom('signals')
    .distinctOn('run_id')
    .select('run_id')
    .select(sql<string>`payload ->> 'state'`.as('state'))
    .where('run_id', 'in', runIds)
    .where('name', '=', pullSignal)
    .where(sql<boolean>`payload ->> 'state' in ('merged', 'closed')`)
    .orderBy('run_id')
    .orderBy('created_at', 'desc')
    .execute();
  return {
    urls: new Map(
      drafts.flatMap((row): [string, string][] => {
        const url = pullUrlOf(row.output);
        return url === undefined ? [] : [[row.run_id, url]];
      }),
    ),
    ends: new Map(
      signals.flatMap((row): [string, PullEnd][] => {
        const end = PullEndWord.safeParse(row.state);
        return end.success ? [[row.run_id, end.data]] : [];
      }),
    ),
  };
}

/**
 * The branch a run works on, as the latest of its steps that stored one keeps it.
 * @param steps The run's steps in their run order, each with the branch its output names, if any.
 * @returns The branch, or nothing before the run made one.
 */
function branchOf(steps: readonly { readonly branch: string | null }[]) {
  const branch = steps.findLast((step) => step.branch !== null && step.branch !== '')?.branch;
  return branch === undefined || branch === null ? {} : { branch };
}

/**
 * Picks what a run's row takes from the other runs of its ticket and from its pull request.
 * @param run The run.
 * @param tickets What the page's tickets share.
 * @param pulls The page's pull requests and what became of them.
 * @returns The card, a retry's origin, revision, pull request and its end, each only when known, and whether a newer revision started after the run.
 */
function sharedOf(run: RunRecord, tickets: TicketFacts, pulls: PullFacts) {
  const ticket = `${run.project_id} ${run.ticket}`;
  const card = tickets.cards.get(ticket);
  const revision = tickets.revisions.get(run.id);
  const pullUrl = pulls.urls.get(run.id);
  const pullEnd = pulls.ends.get(run.id);
  const latest = tickets.newest.get(ticket);
  const origin = run.trigger_key.startsWith('retry:') ? tickets.origins.get(ticket) : undefined;
  return {
    ...(card === undefined ? {} : { card }),
    ...(origin === undefined ? {} : { origin }),
    ...(revision === undefined ? {} : { revision }),
    ...(pullUrl === undefined ? {} : { pullUrl }),
    ...(pullEnd === undefined ? {} : { pullEnd }),
    replaced: latest !== undefined && latest > run.created_at,
  };
}

/**
 * Reads the requesters and steps of some runs and builds their facts.
 * @param database The typed database.
 * @param runs The runs, all in visible projects.
 * @param visible The visible projects.
 * @returns The facts in the runs' order, or the database failure.
 */
export async function factsOf(
  database: Database,
  runs: readonly RunRecord[],
  visible: Visible,
): Promise<Result<RunFacts[], DatabaseFailure>> {
  const runIds = runs.map((run) => run.id);
  const memberIds = [...new Set(runs.flatMap((run) => run.requested_by ?? []))];
  const loaded = await read(database, async (reader) => ({
    members:
      memberIds.length === 0
        ? []
        : await reader
            .selectFrom('members')
            .select(['id', 'email', 'display_name'])
            .where('id', 'in', memberIds)
            .execute(),
    steps:
      runIds.length === 0
        ? []
        : await reader
            .selectFrom('steps')
            .select(['run_id', 'stage', 'name', 'status', 'started_at'])
            .select(sql<string | null>`output ->> 'branch'`.as('branch'))
            .where('run_id', 'in', runIds)
            .orderBy('seq')
            .execute(),
    tickets: await ticketsOf(reader, runs),
    pulls: await pullsOf(reader, runIds),
  }));
  if (!loaded.ok) return loaded;
  const names = new Map(loaded.value.members.map((m) => [m.id, m.display_name || m.email]));
  const steps = Map.groupBy(loaded.value.steps, (step) => step.run_id);
  return ok(
    runs.map((run) => ({
      run,
      project: visible.get(run.project_id) ?? '',
      requester: run.requested_by === null ? null : (names.get(run.requested_by) ?? null),
      steps: (steps.get(run.id) ?? []).map((step) => ({
        stage: step.stage,
        name: step.name,
        status: step.status,
        started_at: step.started_at,
      })),
      ...branchOf(steps.get(run.id) ?? []),
      ...sharedOf(run, loaded.value.tickets, loaded.value.pulls),
    })),
  );
}
