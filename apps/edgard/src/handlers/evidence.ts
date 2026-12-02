import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { parseRow, read, stepRow, type Database } from '@edgar/database';
import { sql, type SqlBool } from 'kysely';
import { z } from 'zod';
import { evidencePlace } from '../cards/evidence';
import { errors } from '../error';

/** What the latest step that carries evidence stores of it: each provider's section, or the code of the failure that left none. Only the fields read here are checked; the rest of the workflow state is dropped. */
const StoredEvidence = z.object({
  evidence: z.array(
    z.union([
      z.object({ mount: z.string(), section: z.string(), take: z.string().optional() }),
      z.object({ mount: z.string(), failure: z.string() }),
    ]),
  ),
});

/** What the providers said: the words of each image's mark by the image's place in the run's folder, in the order they show them, the folder each provider's images are in, none when its evidence is missing, and the lines a reader reads beside them. */
export interface Said {
  readonly labels: ReadonlyMap<string, string>;
  readonly folders: ReadonlyMap<string, string | undefined>;
  readonly notes: readonly string[];
}

/** The most lines, and the most characters of one line and of one label, a run page shows. */
const limits = { notes: 60, line: 300, label: 200 };

/** A markdown image of one of the provider's files. */
const imageMark = /!\[([^\]\n]*)\]\(evidence:([A-Za-z0-9][A-Za-z0-9._-]*)\)/g;

/**
 * Keeps the lines of a section a reader reads as text: no heading, table or image.
 * @param section The section.
 * @returns The lines, without their list marks and code marks.
 */
function linesOf(section: string): string[] {
  return section
    .split('\n')
    .filter((line) => !/^\s*(?:#|\||$)/.test(line) && !line.includes(']('))
    .map((line) =>
      line
        .replace(/^\s*- /, '')
        .replaceAll('`', '')
        .trim()
        .slice(0, limits.line),
    );
}

/**
 * Reads what the providers said of a change.
 * @param evidence What the run stored of it.
 * @returns The labels and the lines.
 */
export function saidOf(evidence: z.output<typeof StoredEvidence>['evidence']): Said {
  const labels = new Map<string, string>();
  const folders = new Map<string, string | undefined>();
  const notes = evidence.flatMap((entry) => {
    if ('failure' in entry) {
      folders.set(entry.mount, undefined);
      return [`The evidence from ${entry.mount} could not be collected: ${entry.failure}.`];
    }
    const folder = evidencePlace(entry.mount, entry.take);
    folders.set(entry.mount, folder);
    for (const [, label, file] of entry.section.matchAll(imageMark))
      if (label !== undefined && label.trim() !== '' && file !== undefined)
        labels.set(`${folder}/${file}`, label.trim().slice(0, limits.label));
    return linesOf(entry.section);
  });
  return { labels, folders, notes: notes.slice(0, limits.notes) };
}

/**
 * Reads what the evidence providers said of a run's change, from its latest step that carries it.
 * @param database The typed database.
 * @param runId The run.
 * @returns What they said, nothing before the run asked them, or the problem.
 */
export async function evidenceSaid(
  database: Database,
  runId: string,
): Promise<Result<Said, Problem>> {
  const found = await read(database, (reader) =>
    reader
      .selectFrom('steps')
      .selectAll()
      .where('run_id', '=', runId)
      .where('name', 'in', ['collect', 'evidence', 'retake'])
      .where(sql<SqlBool>`output -> 'evidence' IS NOT NULL`)
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirst(),
  );
  if (!found.ok) return found;
  if (found.value === undefined) return ok({ labels: new Map(), folders: new Map(), notes: [] });
  const step = parseRow(stepRow, 'steps', found.value.id, found.value);
  if (!step.ok) return step;
  const parsed = StoredEvidence.safeParse(step.value.output);
  return parsed.success
    ? ok(saidOf(parsed.data.evidence))
    : err(problem(errors, 'error_step_output_invalid', { run: runId, step: step.value.name }));
}
