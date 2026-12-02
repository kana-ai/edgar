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

/** The file an edit names. */
const Edited = z.object({ file_path: z.string().min(1) });

/** Why an edit Claude Code asks about is refused. */
export const notNote =
  'Only a person changes this file. Of the files Claude Code protects, a session may edit the Markdown notes under .claude in its checkout. Leave this one as it is and go on.';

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
 * Tells whether a tool call edits a Markdown note in a `.claude` folder of the checkout, such as a skill; settings, hooks and every other file there are not notes, and neither is one whose real file is not Markdown inside the checkout.
 * @param checkout The checkout's folder.
 * @param tool The Claude tool name.
 * @param input The tool input.
 * @returns Whether it edits a note.
 */
export function editsNote(
  checkout: string,
  tool: string,
  input: Readonly<Record<string, unknown>>,
): boolean {
  const edited = Edited.safeParse(input);
  if (!edited.success || guardToolOf(tool, 'shell') !== 'fs.edit') return false;
  const path = resolve(checkout, edited.data.file_path);
  const [root, real] = [followed(checkout), realOf(path)];
  if (root === undefined || real === undefined) return false;
  const named = relative(checkout, path);
  return (
    named.split('/').slice(0, -1).includes('.claude') &&
    [named, relative(root, real)].every((note) => note.endsWith('.md') && inside(checkout, note))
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
  const decision = editsNote(checkout, hook.data.tool_name, hook.data.tool_input)
    ? { behavior: 'allow' }
    : { behavior: 'deny', message: notNote };
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision },
  });
}
