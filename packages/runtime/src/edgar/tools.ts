import { err, fromPromise, ok, problem, type Problem, type Result } from '@edgar/core';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { errors } from '../error';

/** One tool of our own runtime: decode and validate, then call; admission runs before `call`. */
export interface ToolDescriptor {
  readonly name: string;
  readonly readsOnly: boolean;
  readonly irreversible: boolean;
  readonly call: (input: unknown, signal: AbortSignal) => Promise<Result<string, Problem>>;
}

/**
 * Replaces one exact, unique match.
 * @param path The file, for messages.
 * @param content The file's text.
 * @param before The exact text to replace.
 * @param after The new text.
 * @returns The new content, or why the match is missing or not unique.
 */
export function editText(
  path: string,
  content: string,
  before: string,
  after: string,
): Result<string, Problem> {
  const count = before === '' ? 0 : content.split(before).length - 1;
  if (count === 0) return err(problem(errors, 'error_edit_no_match', { path }));
  if (count > 1) return err(problem(errors, 'error_edit_ambiguous', { path, count }));
  return ok(content.replace(before, () => after));
}

/**
 * Resolves a path inside the checkout with every symlink followed; a path that leaves the checkout, or reaches into a `.git` folder, is reported as not found.
 * @param root The checkout root.
 * @param path The path the model named.
 * @returns The real absolute path, or `error_path_outside`.
 */
export async function insideRoot(root: string, path: string): Promise<Result<string, Problem>> {
  const outside = err(problem(errors, 'error_path_outside', { path }));
  if (isAbsolute(path)) return outside;
  const base = await fromPromise(
    () => realpath(root),
    () => undefined,
  );
  const real = base.ok
    ? await fromPromise(
        () => realpath(resolve(base.value, path)),
        () => undefined,
      )
    : base;
  if (!base.ok || !real.ok) return outside;
  const fromRoot = relative(base.value, real.value);
  const escapes = fromRoot === '' || fromRoot.startsWith('..') || isAbsolute(fromRoot);
  return escapes || fromRoot.split(sep).includes('.git') ? outside : ok(real.value);
}

/**
 * Reads a file without following a symlink swapped in after the path was resolved.
 * @param path The real path.
 * @returns The text.
 */
async function readNoFollow(path: string): Promise<string> {
  await using handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  return await handle.readFile('utf8');
}

/**
 * Writes a file without following a symlink swapped in after the path was resolved.
 * @param path The real path.
 * @param content The new text.
 * @returns Nothing.
 */
async function writeNoFollow(path: string, content: string): Promise<void> {
  await using handle = await open(
    path,
    constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW,
  );
  await handle.writeFile(content);
}

/**
 * Decodes a tool input against its schema.
 * @param tool The tool name.
 * @param schema The schema.
 * @param input What the model sent.
 * @returns The input, or `error_tool_input`.
 */
function decode<T>(tool: string, schema: z.ZodType<T>, input: unknown): Result<T, Problem> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return ok(parsed.data);
  return err(
    problem(errors, 'error_tool_input', {
      tool,
      reason: parsed.error.issues[0]?.message ?? 'invalid',
    }),
  );
}

/**
 * Builds the file tools of one checkout: read, and edit by exact unique match.
 * @param root The checkout root.
 * @returns The tools.
 */
export function fileTools(root: string): readonly ToolDescriptor[] {
  const failed = (tool: string) => (thrown: unknown) =>
    problem(errors, 'error_tool_failed', {
      tool,
      reason: thrown instanceof Error ? thrown.message : 'unknown',
    });
  const read: ToolDescriptor = {
    name: 'fs.read',
    readsOnly: true,
    irreversible: false,
    call: async (input) => {
      const decoded = decode('fs.read', z.strictObject({ path: z.string().min(1) }), input);
      const path = decoded.ok ? await insideRoot(root, decoded.value.path) : decoded;
      return path.ok ? fromPromise(() => readNoFollow(path.value), failed('fs.read')) : path;
    },
  };
  const edit: ToolDescriptor = {
    name: 'fs.edit',
    readsOnly: false,
    irreversible: false,
    call: async (input) => {
      const decoded = decode(
        'fs.edit',
        z.strictObject({ path: z.string().min(1), before: z.string(), after: z.string() }),
        input,
      );
      if (!decoded.ok) return decoded;
      const path = await insideRoot(root, decoded.value.path);
      if (!path.ok) return path;
      const content = await fromPromise(() => readNoFollow(path.value), failed('fs.edit'));
      const edited = content.ok
        ? editText(decoded.value.path, content.value, decoded.value.before, decoded.value.after)
        : content;
      if (!edited.ok) return edited;
      const written = await fromPromise(
        () => writeNoFollow(path.value, edited.value),
        failed('fs.edit'),
      );
      return written.ok ? ok(`edited ${decoded.value.path}`) : written;
    },
  };
  return [read, edit];
}
