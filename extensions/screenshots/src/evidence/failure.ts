import type { RunEvidence, SandboxProgram } from '@edgar/core';
import type { Built } from '../program/shapes';

/** Why a copy's pages could not be reached: a step of its build failed, or its own server was not ready. */
export type Failure = Extract<Built, { kind: 'failed' }>['step'] | 'server';

/**
 * Says why a copy's pages could not be reached.
 * @param failure Why.
 * @param program The program it is built with.
 * @returns The words.
 */
function why(failure: Failure, program: string): string {
  switch (failure) {
    case 'program':
      return `it is built with \`${program}\`, which this host does not have`;
    case 'registry':
      return 'its packages come from a private registry';
    case 'install':
      return 'its packages could not be installed';
    case 'prepare':
      return 'the line that `prepare` sets for it failed';
    case 'build':
      return 'its build failed';
    case 'page':
      return 'nothing in it makes or serves a page that shows the change';
    case 'server':
      return 'its server ended or was not ready within a minute';
    default:
      failure satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Says that there is no picture of a package, and why.
 * @param folder The package's folder.
 * @param copy The copy whose pages could not be reached.
 * @param failure Why not, with the program it is built with and whether it was stopped for its time.
 * @returns The section.
 */
export function unseen(
  folder: string,
  copy: SandboxProgram['copy'],
  failure: { readonly step: Failure; readonly program: string; readonly late: boolean },
): RunEvidence {
  const path = folder.replaceAll(/[^A-Za-z0-9/._-]/g, '?').slice(0, 80);
  const named = folder === '.' ? 'the repository' : `\`${path}\``;
  const where = copy === 'base' ? 'on the base commit' : 'with this change';
  const reason = `${why(failure.step, failure.program)}${failure.late ? ' in time' : ''}`;
  return {
    section: `### Screenshots\n\nThere is no picture of ${named}: ${where}, ${reason}.`,
    files: [],
  };
}
