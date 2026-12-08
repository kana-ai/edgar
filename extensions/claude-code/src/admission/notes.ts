import { fromThrowing, inside } from '@edgar/core';
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { guardToolOf } from './tools';

/** The part of Claude Code's `PermissionRequest` hook input read here. */
const PermissionRequest = z.object({
  hook_event_name: z.literal('PermissionRequest'),
  tool_name: z.string().min(1),
  tool_input: z.record(z.string(), z.unknown()),
});

/** The file an edit names: a file, or a notebook. */
const Edited = z.union([
  z.object({ file_path: z.string().min(1) }),
  z.object({ notebook_path: z.string().min(1) }),
]);

/** Why an edit Claude Code asks about is refused. */
export const refusedEdit =
  'A session changes files only inside its checkout, never in its .git folder, and inside a .claude folder only Markdown notes. Leave this file as it is and go on.';

/**
 * Follows every link of a path that exists.
 * @param path The absolute path.
 * @returns The real path, or undefined when it cannot be read.
 */
function followed(path: string): string | undefined {
  const real = fromThrowing(
    () => realpathSync(path),
    () => undefined,
  );
  return real.ok ? real.value : undefined;
}

/**
 * Finds where a file really is, through every link; a file that does not exist yet is found through its nearest folder that does.
 * @param path The absolute path.
 * @returns The real path, or undefined when it cannot be read or is a link to nothing.
 */
function realOf(path: string): string | undefined {
  const real = followed(path);
  if (real !== undefined) return real;
  const entry = fromThrowing(
    () => lstatSync(path, { throwIfNoEntry: false }),
    () => undefined,
  );
  const parent = dirname(path);
  if (!entry.ok || entry.value !== undefined || parent === path) return undefined;
  const folder = realOf(parent);
  return folder === undefined ? undefined : join(folder, basename(path));
}

/**
 * Reads the path an edit names.
 * @param input The tool input.
 * @returns The path, or undefined when the input names none.
 */
function editedPath(input: Readonly<Record<string, unknown>>): string | undefined {
  const edited = Edited.safeParse(input);
  if (!edited.success) return undefined;
  return 'file_path' in edited.data ? edited.data.file_path : edited.data.notebook_path;
}

/**
 * Tells whether a path inside the checkout is one a session may change: nothing in .git, and inside a .claude folder only Markdown notes, since Claude Code's settings, hooks and scripts there would run for every person who opens the repository.
 * @param named The path, relative to the checkout.
 * @returns Whether a session may change it.
 */
function mayChange(named: string): boolean {
  const parts = named.split('/');
  if (parts[0] === '.git') return false;
  return !parts.slice(0, -1).includes('.claude') || named.endsWith('.md');
}

/**
 * Tells whether a tool call edits a file a session may change: a file whose real place, through every link, is inside the checkout, outside its .git folder and, inside a .claude folder, a Markdown note. Which of those files a project keeps for a person is the guard's decision, made before Claude Code asks, and its never_edit files are read-only in the sandbox.
 * @param checkout The checkout's folder.
 * @param tool The Claude tool name.
 * @param input The tool input.
 * @returns Whether it edits a file the session may change.
 */
export function editsCheckout(
  checkout: string,
  tool: string,
  input: Readonly<Record<string, unknown>>,
): boolean {
  const file = editedPath(input);
  if (file === undefined || guardToolOf(tool, 'shell') !== 'fs.edit') return false;
  const path = resolve(checkout, file);
  const [root, real] = [followed(checkout), realOf(path)];
  if (root === undefined || real === undefined) return false;
  return [relative(checkout, path), relative(root, real)].every(
    (named) => inside(checkout, named) && mayChange(named),
  );
}

/**
 * Answers Claude Code's `PermissionRequest` hook, which asks about an edit of a file Claude Code protects after the guard allowed the call: yes for a note, no for anything else.
 * @param text The hook input.
 * @param checkout The checkout's folder.
 * @returns The JSON Claude Code reads, or undefined when the input is not a permission request.
 */
export function permissionOutput(text: string, checkout: string): string | undefined {
  const json = fromThrowing(
    (): unknown => JSON.parse(text),
    () => undefined,
  );
  const hook = PermissionRequest.safeParse(json.ok ? json.value : undefined);
  if (!hook.success) return undefined;
  const { tool_name: tool, tool_input: input } = hook.data;
  const refused = guardToolOf(tool, 'shell') === 'fs.edit' && !editsCheckout(checkout, tool, input);
  const decision = refused ? { behavior: 'deny', message: refusedEdit } : { behavior: 'allow' };
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision },
  });
}
