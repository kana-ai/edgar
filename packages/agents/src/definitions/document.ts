import {
  describeThrown,
  err,
  fromThrowing,
  ok,
  problem,
  type Problem,
  type Problems,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';

/** A markdown file split into its parsed front matter and its text. */
export interface Document {
  readonly data: unknown;
  readonly body: string;
}

const fenced = /^---([^\r\n]*)\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n([\s\S]*))?$/;

/**
 * Splits a markdown file into its plain YAML front matter and its text; code fences such as ---js are refused.
 * @param file The file's path, for messages.
 * @param text The file's text.
 * @returns The front matter as parsed YAML and the text after it, or the problem.
 */
export function splitDocument(file: string, text: string): Result<Document, Problems> {
  const match = fenced.exec(text);
  if (match === null) return err([problem(errors, 'error_frontmatter_missing', { file })]);
  const fence = match[1]?.trim() ?? '';
  if (fence !== '') {
    return err([problem(errors, 'error_frontmatter_executable', { file, fence: `---${fence}` })]);
  }
  const data = fromThrowing(
    (): unknown => Bun.YAML.parse(match[2] ?? ''),
    (thrown) => [
      problem(errors, 'error_frontmatter_unreadable', { file, reason: describeThrown(thrown) }),
    ],
  );
  if (!data.ok) return data;
  return ok({ data: data.value ?? {}, body: match[3] ?? '' });
}

/**
 * Lists the keys an object schema accepts at a path, walking nested object schemas.
 * @param schema The schema at the current level.
 * @param path The path below it.
 * @returns The accepted keys joined for a message.
 */
function acceptedKeys(schema: unknown, path: readonly PropertyKey[]): string {
  if (!(schema instanceof z.ZodObject)) return 'see the documentation';
  const [head, ...rest] = path;
  const shape: Readonly<Record<string, unknown>> = schema.shape;
  return head === undefined
    ? Object.keys(shape).join(', ')
    : acceptedKeys(shape[String(head)], rest);
}

/**
 * Turns one schema issue into a problem that names the file, the key and, for an unknown key, the accepted ones.
 * @param file The file the value came from.
 * @param schema The schema the value was checked against.
 * @param issue The issue.
 * @returns The problem.
 */
function issueToProblem(file: string, schema: z.ZodType, issue: z.core.$ZodIssue): Problem {
  const where = issue.path.length === 0 ? 'the front matter' : issue.path.map(String).join('.');
  if (issue.code !== 'unrecognized_keys') {
    return problem(errors, 'error_invalid_value', { file, where, reason: issue.message });
  }
  return problem(errors, 'error_unknown_key', {
    file,
    where,
    keys: issue.keys.map((key) => `"${key}"`).join(', '),
    accepted: acceptedKeys(schema, issue.path),
  });
}

/**
 * Checks parsed front matter against a strict schema.
 * @param file The file the value came from.
 * @param schema The schema.
 * @param data The parsed front matter.
 * @returns The typed front matter, or one problem per issue.
 */
export function parseFrontmatter<Schema extends z.ZodType>(
  file: string,
  schema: Schema,
  data: unknown,
): Result<z.output<Schema>, Problems> {
  const parsed = schema.safeParse(data);
  if (parsed.success) return ok(parsed.data);
  return err(parsed.error.issues.map((issue) => issueToProblem(file, schema, issue)));
}
