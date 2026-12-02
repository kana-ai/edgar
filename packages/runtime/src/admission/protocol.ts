import { fromThrowing, type Result } from '@edgar/core';
import { z } from 'zod';

/** One tool call the guard is asked about: one JSON line on the session's guard socket. */
export const GuardRequest = z.strictObject({
  callId: z.string().regex(/^[!-~]{1,200}$/),
  tool: z.string().min(1).max(113),
  input: z.record(z.string(), z.unknown()),
});
/** One tool call the guard is asked about. */
export type GuardRequest = z.infer<typeof GuardRequest>;

/** The guard's answer: one JSON line back. */
export const GuardAnswer = z.strictObject({
  decision: z.enum(['allow', 'deny']),
  clearedBy: z.enum(['policy', 'reviewer', 'person']),
  reason: z.string().max(500),
});
/** The guard's answer. */
export type GuardAnswer = z.infer<typeof GuardAnswer>;

/** The key a session proves itself with, since a socket's path is no secret. */
const key = z.string().min(1).max(200);

/** A call the host is asked to run for a session: one JSON line on the session's guard socket. */
export const ToolCallRequest = GuardRequest.extend({ run: z.literal(true), key });
/** A call a session asks the host to run, with the session's key. */
export type HostCall = Omit<z.infer<typeof ToolCallRequest>, 'run'>;

/** What a call the host ran answers: one JSON line back, `ok` telling whether the tool answered. */
export const ToolAnswer = z.strictObject({ ok: z.boolean(), text: z.string() });
/** What a call the host ran answers. */
export type ToolAnswer = z.infer<typeof ToolAnswer>;

/** A session asks what its tools are: one JSON line on the session's guard socket. */
export const ToolListRequest = z.strictObject({ list: z.literal(true), key });

/** One tool as an agent is told of it: its name, what it does, and the JSON schema of its input. */
export const ListedTool = z.strictObject({
  name: z.string(),
  description: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
});
/** One tool as an agent is told of it. */
export type ListedTool = z.infer<typeof ListedTool>;

/** The tools a session holds: one JSON line back. */
export const ToolList = z.strictObject({ tools: z.array(ListedTool) });

/** The largest request line the guard reads, in bytes; a longer one is denied. */
export const requestLimit = 1_048_576;

/**
 * Builds a deny answer, the answer to every failure.
 * @param reason Why the call is denied.
 * @returns The answer.
 */
export function denied(reason: string): GuardAnswer {
  return { decision: 'deny', clearedBy: 'policy', reason };
}

/**
 * Writes a value as one protocol line.
 * @param value The request or answer.
 * @returns The JSON text and a newline.
 */
export function encodeLine(
  value:
    | GuardRequest
    | GuardAnswer
    | ToolAnswer
    | z.infer<typeof ToolCallRequest>
    | z.infer<typeof ToolListRequest>
    | z.infer<typeof ToolList>,
): string {
  return `${JSON.stringify(value)}\n`;
}

/**
 * Reads one protocol line against its schema.
 * @param schema The request or answer schema.
 * @param line The line, without its newline.
 * @returns The value, or why it is malformed.
 */
export function decodeLine<T>(schema: z.ZodType<T>, line: string): Result<T, string> {
  const json = fromThrowing(
    (): unknown => JSON.parse(line),
    () => 'not JSON',
  );
  if (!json.ok) return json;
  const parsed = schema.safeParse(json.value);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, error: 'not a valid message' };
}
