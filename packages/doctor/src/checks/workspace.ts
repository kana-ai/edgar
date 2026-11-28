import { loadWorkspace, type Workspace } from '@edgar/configuration';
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
