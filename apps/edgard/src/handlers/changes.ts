import type { OutputOf } from '@edgar/contracts';
import { err, inside, ok, problem, recordedPaths, type Problem, type Result } from '@edgar/core';
import { parseRow, read, stepRow, type Database } from '@edgar/database';
import { gitPort, type GitPort } from '@edgar/runtime';
import { sql } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';
import type { Handler, HandlerContext } from '../http/pipeline';
import { shown } from './folder';
import { findRun } from './record';

/** What the changes list and diff read of card.to-pr's step output: each round's changed paths and the run's checkout. Only these fields are checked, so a round that gains a field, such as the bouncer's risk, still reads; card.to-pr checks its whole state strictly when it writes it. */
const RoundsOutput = z.object({
  rounds: z.array(z.object({ changedPaths: z.array(z.string()) })),
  slot: z
    .object({ path: z.string().startsWith('/'), base: z.string().regex(/^[0-9a-f]{40}$/) })
    .optional(),
});

/** The paths a run's latest review round recorded, and the run's checkout while it is known. */
interface Recorded {
  readonly paths: readonly string[];
  readonly slot: z.output<typeof RoundsOutput>['slot'];
}

type DiffLine = OutputOf<'runsDiff'>['lines'][number];

const fileLimit = 2000;

const lineLimit = 20_000;

const textLimit = 4000;

/**
 * Reads what the latest step output with review rounds recorded, in a run the member may see.
 * @param database The typed database.
 * @param context Who asks.
 * @param runId The run.
 * @returns The latest round's paths and the checkout, none before the first round, `error_run_not_found` for a run the member cannot see, or the problem.
 */
async function recorded(
  database: Database,
  context: HandlerContext,
  runId: string,
): Promise<Result<Recorded, Problem>> {
  const found = await findRun(database, context.scope, runId);
  if (!found.ok) return found;
  const row = await read(database, (reader) =>
    reader
      .selectFrom('steps')
      .selectAll()
      .where('run_id', '=', runId)
      .where(sql<boolean>`output ? 'rounds'`)
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirst(),
  );
  if (!row.ok) return row;
  if (row.value === undefined) return ok({ paths: [], slot: undefined });
  const step = parseRow(stepRow, 'steps', row.value.id, row.value);
  if (!step.ok) return step;
  const parsed = RoundsOutput.safeParse(step.value.output);
  if (!parsed.success)
    return err(problem(errors, 'error_step_output_invalid', { run: runId, step: step.value.name }));
  return ok({ paths: parsed.data.rounds.at(-1)?.changedPaths ?? [], slot: parsed.data.slot });
}

/**
 * Reads the lines of a unified diff: hunk lines numbered from their hunk headers, everything else dropped.
 * @param text The output of git diff.
 * @returns The lines; an added or context line carries its new number, a removed line its old one.
 */
export function diffLines(text: string): readonly DiffLine[] {
  const lines: DiffLine[] = [];
  let before = 0;
  let after = 0;
  let inHunk = false;
  for (const raw of text.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk !== null) {
      before = Number(hunk[1] ?? 0);
      after = Number(hunk[2] ?? 0);
      inHunk = true;
    } else if (raw.startsWith('diff ')) inHunk = false;
    else if (inHunk && raw.startsWith('+'))
      lines.push({ kind: 'add', number: after++, text: raw.slice(1) });
    else if (inHunk && raw.startsWith('-'))
      lines.push({ kind: 'remove', number: before++, text: raw.slice(1) });
    else if (inHunk && raw.startsWith(' ')) {
      lines.push({ kind: 'context', number: after, text: raw.slice(1) });
      before += 1;
      after += 1;
    }
  }
  return lines;
}

/**
 * Builds the diff of one file, cutting the line count and each line to the route's limits, with key shapes redacted.
 * @param path The file's path.
 * @param lines Its diff lines.
 * @returns The diff.
 */
export function diffOf(path: string, lines: readonly DiffLine[]): OutputOf<'runsDiff'> {
  const kept = lines.slice(0, lineLimit).map((line) => {
    const text = shown(line.text, textLimit);
    return { line: { ...line, text: text.text }, cut: text.truncated };
  });
  return {
    path,
    truncated: lines.length > lineLimit || kept.some((line) => line.cut),
    lines: kept.map((line) => line.line),
  };
}

/** A changed file's line counts. */
type Counts = { readonly added: number; readonly removed: number };

/**
 * Reads the output of `git diff --numstat -z --no-renames`: each record is the lines added, the lines removed and the path, ended by a NUL; a binary file counts 0 and 0.
 * @param text The output.
 * @returns The counts by path.
 */
export function numstatOf(text: string): ReadonlyMap<string, Counts> {
  const counts = new Map<string, Counts>();
  for (const record of text.split('\0')) {
    const match = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(record);
    if (match === null) continue;
    const [, added = '-', removed = '-', path = ''] = match;
    counts.set(path, {
      added: added === '-' ? 0 : Number(added),
      removed: removed === '-' ? 0 : Number(removed),
    });
  }
  return counts;
}

/**
 * Counts the lines each file changed against the run's base, in the run's checkout, from the same git diff the Changes tab shows.
 * shortcut: every count is 0 once the checkout is gone or git fails, and the list still shows; store the counts with each round if they must outlive the checkout.
 * @param git The git port.
 * @param slot The run's checkout, while it is known.
 * @returns The counts by path; none without a checkout.
 */
async function countsOf(
  git: GitPort,
  slot: Recorded['slot'],
): Promise<ReadonlyMap<string, Counts>> {
  if (slot === undefined || !(await git.exists(slot.path))) return new Map();
  const ran = await git.run([
    '-C',
    slot.path,
    'diff',
    '--numstat',
    '-z',
    '--no-renames',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    slot.base,
  ]);
  return ran.ok ? numstatOf(ran.value) : new Map();
}

/**
 * Builds the handler that lists the files a run's latest review round changed, with the lines each added and removed while the run's checkout is there.
 * @param dependencies The database, and the git port tests replace.
 * @returns The handler.
 */
export function createRunsChanges(dependencies: {
  readonly database: Database;
  readonly git?: GitPort;
}): Handler<'runsChanges'> {
  const { database, git = gitPort } = dependencies;
  return async (input, context) => {
    const found = await recorded(database, context, input.runId);
    if (!found.ok) return found;
    const counts = await countsOf(git, found.value.slot);
    return ok({
      truncated: found.value.paths.length > fileLimit,
      files: found.value.paths
        .slice(0, fileLimit)
        .map((path) => ({ path, ...(counts.get(path) ?? { added: 0, removed: 0 }) })),
    });
  };
}

/**
 * Builds the handler that diffs one changed file against the run's base, in the run's checkout through the fixed-environment git port. Only a path the latest round recorded, inside the checkout, is ever passed to git, as a literal pathspec; once the checkout is gone the diff is `error_diff_unavailable`. shortcut: a new file git does not track yet shows no lines; diff with --no-index for untracked paths if that matters.
 * @param dependencies The database, and the git port tests replace.
 * @returns The handler.
 */
export function createRunsDiff(dependencies: {
  readonly database: Database;
  readonly git?: GitPort;
}): Handler<'runsDiff'> {
  const { database, git = gitPort } = dependencies;
  return async (input, context) => {
    const found = await recorded(database, context, input.runId);
    if (!found.ok) return found;
    const { paths, slot } = found.value;
    const notRecorded = err(
      problem(errors, 'error_path_not_recorded', { run: input.runId, path: input.path }),
    );
    const kept = recordedPaths({ root: slot?.path ?? '/', paths }, [input.path]);
    const path = kept.ok ? kept.value[0] : undefined;
    if (path === undefined) return notRecorded;
    if (slot === undefined || !inside(slot.path, path) || !(await git.exists(slot.path)))
      return err(problem(errors, 'error_diff_unavailable', { run: input.runId, path }));
    const ran = await git.run([
      '-C',
      slot.path,
      '--literal-pathspecs',
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      slot.base,
      '--',
      path,
    ]);
    if (!ran.ok) return ran;
    return ok(diffOf(path, diffLines(ran.value)));
  };
}
