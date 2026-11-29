import { loadWorkspace, type Workspace } from '@edgar/configuration';
import { describeThrown, fromPromise, problem } from '@edgar/core';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { errors } from '../error';
import type { Check } from '../report/check';
import { failures, pass } from '../report/check';

/** Loads a workspace; replaced in tests. */
export type LoadWorkspace = typeof loadWorkspace;

/** The workspace check, and the workspace when it loaded. */
export interface WorkspaceCheck {
  readonly checks: readonly Check[];
  readonly workspace: Workspace | undefined;
}

/**
 * Checks a workspace's data files.
 * @param root The workspace root.
 * @param load Loads the workspace.
 * @returns The check, and the workspace when it loaded.
 */
export async function checkWorkspace(
  root: string,
  load: LoadWorkspace = loadWorkspace,
): Promise<WorkspaceCheck> {
  const loaded = await load(root);
  if (!loaded.ok) return { checks: failures('workspace', loaded.error), workspace: undefined };
  const count = loaded.value.projects.length;
  const detail = `${loaded.value.file.workspace.name}, ${count} project${count === 1 ? '' : 's'}`;
  return { checks: [pass('workspace', detail)], workspace: loaded.value };
}

/**
 * Checks that the folder `[checks] scripts` names is a real folder of the workspace, not a link, so checks can call its scripts.
 * @param workspace The workspace, when it loaded.
 * @returns No line when no folder is named; else one pass or one failure.
 */
export async function checkScripts(workspace: Workspace | undefined): Promise<readonly Check[]> {
  const folder = workspace?.file.checks?.scripts;
  if (workspace === undefined || folder === undefined) return [];
  const found = await fromPromise(() => lstat(join(workspace.root, folder)), describeThrown);
  return found.ok && found.value.isDirectory()
    ? [pass('scripts', `checks call the scripts in ${folder}`)]
    : failures('scripts', [problem(errors, 'error_check_scripts_missing', { folder })]);
}
