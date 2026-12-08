import type { SlotFacts } from '@edgar/extension-workflows';
import { err, ok, problem, runId, type Problem, type Result } from '@edgar/core';
import type { GitPort, Repository } from '@edgar/runtime';
import { basename, join } from 'node:path';
import { errors } from '../error';
import type { CheckoutContext } from './checkout';

/** A clean copy of a run's repository: its folder, its project and whether its setup finished; disposing it removes it. */
export interface Copy extends AsyncDisposable {
  readonly project: string;
  readonly path: string;
  readonly ready: boolean;
}

/** What a copy is made of: the repository and project of the run, the commit it starts at, and what is put into it before its setup. */
interface CopySource {
  readonly repository: Repository;
  readonly project: string;
  readonly base: string;
  readonly change?: (copy: string) => Promise<Result<void, Problem>>;
}

/**
 * Finds the repository and project of the run a slot belongs to, from the slot's folder name.
 * @param checkout The checkout context.
 * @param path The slot.
 * @returns The run, its repository and its project, or why the slot is not a run's.
 */
export async function targetOf(checkout: CheckoutContext, path: string) {
  const run = runId.safeParse(basename(path));
  if (!run.success) return err(problem(errors, 'error_checkout_path_refused', { path }));
  const found = await checkout.repositoryOf(run.data);
  return found.ok ? ok({ ...found.value, run: run.data }) : found;
}

/**
 * Makes a copy of a run's repository from its mirror, as a slot of its own, and readies it like one. A copy its change cannot be put into is removed at once.
 * A worker that dies meanwhile leaves the copy in the slots folder, where the slot sweep removes it once it is a day old.
 * @param checkout The checkout context.
 * @param source What the copy is made of.
 * @param signal Stops its setup.
 * @returns The copy, or why it could not be made.
 */
export async function copyOf(
  checkout: CheckoutContext,
  source: CopySource,
  signal: AbortSignal,
): Promise<Result<Copy, Problem>> {
  const id = runId.parse(crypto.randomUUID());
  const made = await checkout.slots.create(id, source.repository, source.base);
  if (!made.ok) return made;
  const { path } = made.value;
  const remove = (): Promise<void> => checkout.slots.remove(id);
  const changed = (await source.change?.(path)) ?? ok(undefined);
  if (!changed.ok) {
    await remove();
    return changed;
  }
  const prepared = await checkout.prepare?.(path, source.project, signal);
  const ready = prepared === undefined || prepared.ok;
  return ok({ path, project: source.project, ready, [Symbol.asyncDispose]: remove });
}

/**
 * Builds the step that puts a slot's change into a copy of its base: git writes the diff of the changed paths, binary files, deletions, modes and links included, into a file of the copy's git folder, and applies it there. What a check wrote beside those paths stays out.
 * @param git The git port.
 * @param slot The slot.
 * @param paths The paths the change touched.
 * @returns The step.
 */
export function changeOf(
  git: GitPort,
  slot: SlotFacts,
  paths: readonly string[],
): (copy: string) => Promise<Result<void, Problem>> {
  return async (copy) => {
    if (paths.length === 0) return ok(undefined);
    const patch = join(copy, '.git', 'edgar-change.patch');
    const at = ['-C', slot.path, '--literal-pathspecs'];
    const plain = ['--no-color', '--no-renames', '--no-ext-diff', '--no-textconv'];
    const written = [`--output=${patch}`, slot.base, '--', ...paths];
    const commands = [
      [...at, 'add', '--intent-to-add', '--all', '--', '.'],
      [...at, 'diff', '--binary', '--full-index', ...plain, ...written],
      ['-C', copy, 'apply', '--binary', '--whitespace=nowarn', '--allow-empty', patch],
    ];
    for (const command of commands) {
      const ran = await git.run(command);
      if (!ran.ok) return ran;
    }
    return ok(undefined);
  };
}
