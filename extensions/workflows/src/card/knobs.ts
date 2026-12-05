import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';
import type { ProjectFacts } from '../shared/state';
import { reviewLimits } from '../verdicts/review';
import { cardWorkflow } from './catalog';

/** The knobs of every workflow a file names, by workflow name, as `[workflows."<name>"]` tables give them. */
type FileKnobs = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** card.to-pr's knobs as `[workflows."card.to-pr"]` names them: how many times round 1's changed lines a review round may grow to, and how many new files beyond the plan, tests not counted, it may touch, before the plan goes back to the planner, whether the bouncer runs on a review round that raised no findings, whether it decides each finding by reading before it reproduces, and whether round 1 asks for every finding and later rounds review only what the fixes changed. */
const CardKnobs = z.strictObject({
  review_growth_ratio: z.number().min(1).max(10).optional(),
  review_extra_files: z.int().min(0).max(50).optional(),
  bounce_without_findings: z.boolean().optional(),
  bounce_reads_first: z.boolean().optional(),
  full_first_review: z.boolean().optional(),
});

/** What a problem names in place of a key for an empty table of a workflow that takes no knobs. */
const emptyTable = '(an empty table)';

/**
 * Names the knobs a parse refused: each unknown key, and each key whose value is out of range.
 * @param error The refused parse.
 * @returns The keys, each once.
 */
function refusedKeys(error: z.ZodError): readonly string[] {
  const keys = error.issues.flatMap((issue) =>
    issue.code === 'unrecognized_keys'
      ? issue.keys
      : issue.path.slice(0, 1).filter((part) => typeof part === 'string'),
  );
  return [...new Set(keys)];
}

/**
 * Checks one file's `[workflows]` tables at worker start: only card.to-pr takes knobs, and each must be one it knows, in range; a table of another workflow is refused even when empty.
 * @param file The file, such as edgar.toml.
 * @param workflows The file's knobs, by workflow name.
 * @returns A problem for each refused knob, none for sound ones.
 */
export function knobProblems(file: string, workflows: FileKnobs): readonly Problem[] {
  return Object.entries(workflows).flatMap(([workflow, knobs]) => {
    const parsed = workflow === cardWorkflow ? CardKnobs.safeParse(knobs) : undefined;
    const keys =
      parsed === undefined ? Object.keys(knobs) : parsed.success ? [] : refusedKeys(parsed.error);
    const named = parsed === undefined && keys.length === 0 ? [emptyTable] : keys;
    return named.map((key) =>
      problem(errors, 'error_workflow_knob_invalid', { file, workflow, key }),
    );
  });
}

/**
 * Reads card.to-pr's knobs for one project, as a run keeps them: each knob its project file sets over edgar.toml's, and the workflow's own for a knob neither sets.
 * @param project The project's name.
 * @param workspace The `[workflows]` of edgar.toml.
 * @param own The `[workflows]` of the project's file.
 * @returns The knobs, or the problem of a knob the start check would have refused.
 */
export function knobsOf(
  project: string,
  workspace: FileKnobs,
  own: FileKnobs,
): Result<ProjectFacts['knobs'], Problem> {
  const parsed = CardKnobs.safeParse({ ...workspace[cardWorkflow], ...own[cardWorkflow] });
  if (!parsed.success) {
    const file = `projects/${project}/edgar.toml`;
    const key = refusedKeys(parsed.error).join(', ');
    return err(
      problem(errors, 'error_workflow_knob_invalid', { file, workflow: cardWorkflow, key }),
    );
  }
  return ok({
    growthRatio: parsed.data.review_growth_ratio ?? reviewLimits.maxGrowthRatio,
    extraFiles: parsed.data.review_extra_files ?? reviewLimits.maxExtraFiles,
    bounceWithoutFindings: parsed.data.bounce_without_findings ?? true,
    bounceReadsFirst: parsed.data.bounce_reads_first ?? false,
    fullFirstReview: parsed.data.full_first_review ?? false,
  });
}
