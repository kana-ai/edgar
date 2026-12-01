import { ok, type Result } from '@edgar/core';
import { read, type Database, type DatabaseFailure } from '@edgar/database';
import { sql } from 'kysely';
import { waitsOnDeploy } from './filters';
import type { Visible } from './projects';
import { cents, chatTriggerPrefix, failureText } from './format';

/** What a part that was cut to its size ends with. */
const cutMark = ' (cut to fit)';

/** The most characters each part holds: the runs going now, the failures, the spend, all workspace facts, one run's facts, the thread so far, and one question or answer in it. */
const sizes = {
  going: 2000,
  failed: 1500,
  spend: 1500,
  facts: 5000,
  run: 5000,
  history: 3000,
  message: 500,
} as const;

const dayMilliseconds = 86_400_000;

/**
 * Cuts text to a size, saying so at its end.
 * @param text The text.
 * @param max The most characters.
 * @returns The text, or its head with the cut mark.
 */
function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - cutMark.length)}${cutMark}`;
}

/**
 * Writes a time to the minute, in UTC.
 * @param date The time.
 * @returns The time, such as 2026-11-25 11:00Z.
 */
function timeOf(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')}Z`;
}

/**
 * Writes micro-dollars as dollars, rounded down to the cent.
 * @param micro The micro-dollars.
 * @returns The dollars, such as $1.23.
 */
function dollars(micro: number): string {
  return `$${(cents(micro) / 100).toFixed(2)}`;
}

/**
 * Names a run in a line: its project, ticket and title.
 * @param slug The project.
 * @param run The run's ticket and title.
 * @returns The name, such as web WEB-1 "Fix the login page".
 */
function nameOf(slug: string, run: { readonly ticket: string | null; readonly title: string }) {
  const ticket = run.ticket === null ? '' : ` ${run.ticket.slice(0, 40)}`;
  return `${slug}${ticket} "${run.title.slice(0, 200)}"`;
}

/**
 * Builds a part: its heading and lines, or the sentence for none, cut to its size.
 * @param heading The heading.
 * @param lines The lines.
 * @param none What the part says when there are no lines.
 * @param max The part's size.
 * @returns The part.
 */
function part(heading: string, lines: readonly string[], none: string, max: number): string {
  return clip(lines.length === 0 ? none : [heading, ...lines].join('\n'), max);
}

/**
 * Lists the runs pending, claimed, running or waiting in some projects, newest first, without Chat runs or merged runs that only wait for their fix to deploy.
 * @param database The typed database.
 * @param visible The projects, at least one.
 * @returns The part, or the database failure.
 */
async function goingPart(database: Database, visible: Visible) {
  const rows = await read(database, (reader) =>
    reader
      .selectFrom('runs')
      .select(['project_id', 'ticket', 'title', 'status', 'started_at', 'created_at'])
      .where('project_id', 'in', [...visible.keys()])
      .where('status', 'in', ['pending', 'claimed', 'running', 'waiting'])
      .where((where) => where.not(waitsOnDeploy(where)))
      .where('trigger_key', 'not like', `${chatTriggerPrefix}%`)
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(20)
      .execute(),
  );
  if (!rows.ok) return rows;
  const lines = rows.value.map(
    (row) =>
      `- ${nameOf(visible.get(row.project_id) ?? '', row)}: ${row.status} since ${timeOf(row.started_at ?? row.created_at)}`,
  );
  const heading = 'Runs running or waiting now, newest first:';
  return ok(part(heading, lines, 'No run is running or waiting now.', sizes.going));
}

/**
 * Lists the last five failed runs of some projects, newest first, with their failure reason, without Chat runs.
 * @param database The typed database.
 * @param visible The projects, at least one.
 * @returns The part, or the database failure.
 */
async function failedPart(database: Database, visible: Visible) {
  const ended = sql<Date>`coalesce(finished_at, updated_at)`;
  const rows = await read(database, (reader) =>
    reader
      .selectFrom('runs')
      .select(['project_id', 'ticket', 'title', 'failure', ended.as('ended')])
      .where('project_id', 'in', [...visible.keys()])
      .where('status', '=', 'failed')
      .where('trigger_key', 'not like', `${chatTriggerPrefix}%`)
      .orderBy(ended, 'desc')
      .orderBy('id', 'desc')
      .limit(5)
      .execute(),
  );
  if (!rows.ok) return rows;
  const lines = rows.value.map((row) => {
    const reason = (failureText(row.failure) ?? 'no reason was recorded').slice(0, 300);
    return `- ${nameOf(visible.get(row.project_id) ?? '', row)}: failed ${timeOf(row.ended)}: ${reason}`;
  });
  return ok(
    part('The last failed runs, newest first:', lines, 'No run failed lately.', sizes.failed),
  );
}

/**
 * Finds where today, this week and the last 7 days start: today and the week at 00:00 UTC, the week on Monday.
 * @param now The time the facts are read at.
 * @returns The three starts.
 */
function windowsOf(now: Date) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const week = today - ((now.getUTCDay() + 6) % 7) * dayMilliseconds;
  const days = now.getTime() - 7 * dayMilliseconds;
  return { today: new Date(today), week: new Date(week), days: new Date(days) };
}

/**
 * Sums the spend of some projects for today, this week and the last 7 days, from the usage table.
 * @param database The typed database.
 * @param visible The projects, at least one.
 * @param now The time the facts are read at.
 * @returns The part, or the database failure.
 */
async function spendPart(database: Database, visible: Visible, now: Date) {
  const { today, week, days } = windowsOf(now);
  const since = (start: Date) =>
    sql<number>`coalesce(sum(cost_micro_usd) filter (where recorded_at >= ${start}), 0)::bigint`;
  const rows = await read(database, (reader) =>
    reader
      .selectFrom('usage')
      .select(['project_id', since(today).as('today'), since(week).as('week')])
      .select(since(days).as('days'))
      .where('project_id', 'in', [...visible.keys()])
      .where('recorded_at', '>=', week < days ? week : days)
      .groupBy('project_id')
      .execute(),
  );
  if (!rows.ok) return rows;
  const lines = rows.value
    .map((row) => ({ ...row, slug: visible.get(row.project_id) ?? '' }))
    .toSorted((left, right) => (left.slug < right.slug ? -1 : 1))
    .map(
      (row) =>
        `- ${row.slug}: today ${dollars(row.today)}, this week ${dollars(row.week)}, last 7 days ${dollars(row.days)}`,
    );
  const heading = 'Spend by project, in UTC; the week starts Monday 00:00:';
  return ok(part(heading, lines, 'No spend in the last 7 days.', sizes.spend));
}

/** What the facts say of spend to an asker who may not see costs. */
const hiddenSpend = 'Spend is shown only to Admins.';

/**
 * Says what a run spent against its cap; an asker who may not see costs learns only whether it reached the cap.
 * @param run What the run spent and its cap, in micro-dollars.
 * @param costs Whether the asker may see costs.
 * @returns The sentence.
 */
export function spendLine(
  run: { readonly spent_micro_usd: number; readonly budget_micro_usd: number },
  costs: boolean,
): string {
  if (costs)
    return `Spent ${dollars(run.spent_micro_usd)} of its ${dollars(run.budget_micro_usd)} cap.`;
  return run.spent_micro_usd >= run.budget_micro_usd
    ? 'It reached its spending cap.'
    : 'It has not reached its spending cap.';
}

/**
 * Builds the facts of a workspace question from Edgar's records, only of the projects the asker sees: the runs going now, the last failed runs with their reason, and the spend by project when the asker may see costs.
 * @param database The typed database.
 * @param visible The projects the asker sees.
 * @param now The time the facts are read at.
 * @param costs Whether the asker may see costs.
 * @returns The facts as plain text, at most 5,000 characters, or the database failure.
 */
export async function workspaceFacts(
  database: Database,
  visible: Visible,
  now: Date,
  costs: boolean,
): Promise<Result<string, DatabaseFailure>> {
  if (visible.size === 0) return ok('You see no project, so Edgar has no records to show.');
  const [going, failed, spend] = await Promise.all([
    goingPart(database, visible),
    failedPart(database, visible),
    costs ? spendPart(database, visible, now) : ok(hiddenSpend),
  ]);
  if (!going.ok) return going;
  if (!failed.ok) return failed;
  if (!spend.ok) return spend;
  return ok(clip([going.value, failed.value, spend.value].join('\n\n'), sizes.facts));
}

/**
 * Reads a run with its project, and its steps in order.
 * @param database The typed database.
 * @param runId The run.
 * @returns The run, undefined when it is gone, and its steps, or the database failure.
 */
async function runRows(database: Database, runId: string) {
  return read(database, (reader) =>
    Promise.all([
      reader
        .selectFrom('runs')
        .innerJoin('projects', 'projects.id', 'runs.project_id')
        .select(['runs.ticket', 'runs.title', 'runs.status', 'runs.failure', 'projects.slug'])
        .select(['runs.spent_micro_usd', 'runs.budget_micro_usd'])
        .where('runs.id', '=', runId)
        .executeTakeFirst(),
      reader
        .selectFrom('steps')
        .select(['name', 'status'])
        .where('run_id', '=', runId)
        .orderBy('seq')
        .limit(100)
        .execute(),
    ]),
  );
}

/**
 * Builds the facts of a run thread from Edgar's records: the run's title, ticket, state, spend, failure reason and steps; the caller checked the asker sees the run.
 * @param database The typed database.
 * @param runId The run.
 * @param costs Whether the asker may see costs.
 * @returns The facts as plain text, at most 5,000 characters, empty for a run that is gone, or the database failure.
 */
export async function runFacts(
  database: Database,
  runId: string,
  costs: boolean,
): Promise<Result<string, DatabaseFailure>> {
  const found = await runRows(database, runId);
  if (!found.ok) return found;
  const [run, steps] = found.value;
  if (run === undefined) return ok('');
  const failure = failureText(run.failure);
  const ticket = run.ticket === null ? '' : `${run.ticket.slice(0, 40)} `;
  const lines = [
    `Run ${runId} in ${run.slug}: ${ticket}"${run.title.slice(0, 200)}", ${run.status}.`,
    spendLine(run, costs),
    ...(failure === null ? [] : [`Failure: ${failure.slice(0, 1000)}`]),
    ...(steps.length === 0
      ? ['No step has started.']
      : ['Steps, in order:', ...steps.map((step) => `- ${step.name}: ${step.status}`)]),
  ];
  return ok(clip(lines.join('\n'), sizes.run));
}

/**
 * Reads the last ten questions of the asker's thread in projects they see, newest first, each with the answer its run stored.
 * @param database The typed database.
 * @param thread The asker and the run the thread is about, null for the workspace thread.
 * @param projects The ids of the projects the asker sees, at least one.
 * @returns The rows, or the database failure.
 */
async function historyRows(
  database: Database,
  thread: { readonly member: string; readonly runId: string | null },
  projects: readonly string[],
) {
  const { runId } = thread;
  return read(database, (reader) =>
    reader
      .selectFrom('chat_messages as message')
      .innerJoin('chat_threads as thread', 'thread.id', 'message.thread_id')
      .select('message.body')
      .select((builder) =>
        builder
          .selectFrom('steps')
          .select(sql<string | null>`steps.output->'said'->>'answer'`.as('answer'))
          .whereRef('steps.run_id', '=', 'message.answer_run_id')
          .where('steps.name', '=', 'answered')
          .where('steps.status', '=', 'succeeded')
          .orderBy('steps.seq', 'desc')
          .limit(1)
          .as('answer'),
      )
      .where('thread.member_id', '=', thread.member)
      .where((where) =>
        runId === null ? where('thread.run_id', 'is', null) : where('thread.run_id', '=', runId),
      )
      .where('message.project_id', 'in', projects)
      .orderBy('message.created_at', 'desc')
      .orderBy('message.id', 'desc')
      .limit(10)
      .execute(),
  );
}

/**
 * Builds the thread so far: the asker's last ten questions in the thread, oldest first, each with Edgar's answer; the oldest are left out first to stay within size.
 * @param database The typed database.
 * @param thread The asker and the run the thread is about, null for the workspace thread.
 * @param visible The projects the asker sees; questions asked in others are left out.
 * @returns The thread as plain text, at most 3,000 characters and empty when it has no question yet, or the database failure.
 */
export async function threadHistory(
  database: Database,
  thread: { readonly member: string; readonly runId: string | null },
  visible: Visible,
): Promise<Result<string, DatabaseFailure>> {
  if (visible.size === 0) return ok('');
  const rows = await historyRows(database, thread, [...visible.keys()]);
  if (!rows.ok) return rows;
  const kept: string[] = [];
  let size = 0;
  for (const row of rows.value) {
    const answer = row.answer ?? null;
    const said =
      answer === null ? 'Edgar did not answer.' : `Edgar answered: ${clip(answer, sizes.message)}`;
    const entry = `Asked: ${clip(row.body, sizes.message)}\n${said}`;
    if (size + entry.length + 2 > sizes.history) break;
    kept.unshift(entry);
    size += entry.length + 2;
  }
  return ok(kept.join('\n\n'));
}
