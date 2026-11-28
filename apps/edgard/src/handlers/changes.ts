import type { OutputOf } from '@edgar/contracts';
import { err, inside, ok, problem, recordedPaths, type Problem, type Result } from '@edgar/core';
import { parseRow, read, stepRow, type Database } from '@edgar/database';
import { gitPort, type GitPort } from '@edgar/runtime';
import { sql } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';
import type { Handler, HandlerContext } from '../http/pipeline';
import { shown } from './folder';
import { findRun } from './runs';

const Finding = z.strictObject({
  id: z.string().min(1).max(100),
  path: z.string().min(1).max(500),
  summary: z.string().min(1).max(1000),
});

/** What card.to-pr stores of its review rounds and its checkout in a step output; only these fields are checked, strictly, and the rest of the workflow state is dropped. */
const RoundsOutput = z.object({
  rounds: z.array(
    z.strictObject({
      round: z.int().min(1),
      changedPaths: z.array(z.string()),
      diffLines: z.int().min(0),
      fingerprint: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('computed'), value: z.string() }),
        z.strictObject({ kind: z.literal('failed') }),
      ]),
      upheld: z.array(Finding),
      dropped: z.array(z.strictObject({ finding: Finding, reason: z.string() })),
      reReviewed: z.boolean(),
      unreviewed: z.string().nullable().optional(),
    }),
  ),
  slot: z
    .strictObject({ path: z.string().startsWith('/'), base: z.string().regex(/^[0-9a-f]{40}$/) })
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

/**
 * Builds the handler that lists the files a run's latest review round changed; no line counts are stored, so both are 0.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createRunsChanges(dependencies: {
  readonly database: Database;
}): Handler<'runsChanges'> {
  return async (input, context) => {
    const found = await recorded(dependencies.database, context, input.runId);
    if (!found.ok) return found;
    return ok({
      truncated: found.value.paths.length > fileLimit,
      files: found.value.paths.slice(0, fileLimit).map((path) => ({ path, added: 0, removed: 0 })),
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
