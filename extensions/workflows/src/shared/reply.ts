import { err, fromThrowing, ok, problem, type CallFailure, type Result } from '@edgar/core';
import { Jump, type StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import type { CardPorts } from './ports';
import { type Reask, reaskReplyLimit, stop, type Stop } from './state';

/** What every agent step ends with: the model's last reply, the model that answered, and whether it was the agent's fallback model; replies stored before the model was recorded have neither. */
export const Reply = z.object({
  text: z.string(),
  model: z.string().optional(),
  fallback: z.boolean().optional(),
});
/** What every agent step ends with. */
export type Reply = z.infer<typeof Reply>;

/**
 * Reads the state an earlier step was stored with; a state that no longer parses is a stop, never a guess.
 * @param ports The ports.
 * @param context The step's context.
 * @param step The earlier step, whose stored input is the state.
 * @param schema The state's schema.
 * @returns The state, or the failure.
 */
export async function carried<T>(
  ports: Pick<CardPorts, 'stored'>,
  context: StepContext,
  step: string,
  schema: z.ZodType<T>,
): Promise<Result<T, CallFailure>> {
  const raw = await ports.stored(context, step);
  if (!raw.ok) return raw;
  const parsed = schema.safeParse(raw.value);
  if (parsed.success) return ok(parsed.data);
  return err(stop(problem(errors, 'error_flow_state_invalid', { step })));
}

/** A reply that matched its step's schema: its value, and the state rid of the step's earlier problems. */
export interface Read<T, S> {
  readonly value: T;
  readonly state: Omit<S, 'reask'>;
}

/**
 * Names where in a reply a schema issue is.
 * @param issue The issue.
 * @returns The dotted path, or "the top level".
 */
function whereOf(issue: z.core.$ZodIssue | undefined): string {
  return issue === undefined || issue.path.length === 0
    ? 'the top level'
    : issue.path.map(String).join('.');
}

/**
 * Says what a schema issue wants, with the size the reply had when a text or a list was too long or too short.
 * @param issue The issue, parsed with its input.
 * @returns The reason, such as "at most 2000 characters; yours had 3412".
 */
function reasonOf(issue: z.core.$ZodIssue): string {
  if (issue.code !== 'too_big' && issue.code !== 'too_small') return issue.message;
  if (issue.origin !== 'string' && issue.origin !== 'array') return issue.message;
  const unit = issue.origin === 'string' ? 'characters' : 'items';
  const bound = issue.code === 'too_big' ? `at most ${issue.maximum}` : `at least ${issue.minimum}`;
  const input = issue.input;
  const had =
    typeof input === 'string' || Array.isArray(input) ? `; yours had ${input.length}` : '';
  return `${bound} ${unit}${had}`;
}

/** A code fence with an optional json tag, anywhere in a reply. */
const fencedBlock = /```(?:json)?[ \t]*\n([\s\S]*?)\n?```/gi;

/** How many opening braces the search for an object inside prose tries before it gives up. */
const objectTries = 200;

/**
 * Parses text as JSON.
 * @param text The text.
 * @returns The parsed value, or not JSON.
 */
function parsed(text: string): Result<unknown, string> {
  return fromThrowing(
    (): unknown => JSON.parse(text),
    () => 'not JSON',
  );
}

/**
 * Finds the outermost JSON object that ends at the text's last closing brace, trying each opening brace from the start, so prose before the object, with braces of its own, is skipped.
 * @param text The text.
 * @returns The first object that parses, or not JSON.
 */
function outermostObject(text: string): Result<unknown, string> {
  const end = text.lastIndexOf('}');
  let start = text.indexOf('{');
  for (let tries = 0; start !== -1 && start < end && tries < objectTries; tries += 1) {
    const value = parsed(text.slice(start, end + 1));
    if (value.ok) return value;
    start = text.indexOf('{', start + 1);
  }
  return err('not JSON');
}

/**
 * Parses an agent's reply as JSON, as models send it: the whole reply, else the last code fence in it, else the outermost object that ends at its last closing brace, so prose around the JSON or a stray fence after it never costs a re-ask; the step's schema still decides whether the value is right.
 * @param text The reply.
 * @returns The parsed value, or not JSON.
 */
export function replyJson(text: string): Result<unknown, string> {
  const trimmed = text.trim();
  const whole = parsed(trimmed);
  if (whole.ok) return whole;
  const fenced = [...trimmed.matchAll(fencedBlock)].at(-1)?.[1];
  const inFence = fenced === undefined ? whole : parsed(fenced);
  return inFence.ok ? inFence : outermostObject(trimmed);
}

/**
 * Parses an agent's reply as one JSON object of a shape. The first reply that does not match goes back to its agent step once, with each problem named in the state, which the step's prompt shows; a second stops the run with the first issue.
 * @param step The agent step the reply came from, which the jump goes back to.
 * @param reply The reply.
 * @param schema The shape.
 * @param state The state the agent step was stored with, which counts the attempt.
 * @returns The value with the state, the jump back to the agent step, or the stop.
 */
export function reread<N extends string, S extends { readonly reask?: Reask | undefined }, T>(
  step: N,
  reply: Reply,
  schema: z.ZodType<T>,
  state: S,
): Result<Read<T, S> | Jump<N, S>, Stop> {
  const { reask: last, ...rest } = state;
  const json = replyJson(reply.text);
  const parsed = schema.safeParse(json.ok ? json.value : undefined, { reportInput: true });
  if (parsed.success) return ok({ value: parsed.data, state: rest });
  const issues = parsed.error.issues;
  if (last?.step === step) {
    const where = whereOf(issues[0]);
    const reason = json.ok ? (issues[0]?.message ?? 'no value') : json.error;
    return err(stop(problem(errors, 'error_flow_answer_invalid', { step, where, reason })));
  }
  const problems = json.ok
    ? issues.slice(0, 20).map((issue) => `${whereOf(issue)}: ${reasonOf(issue)}`.slice(0, 300))
    : ['the top level: not JSON'];
  const reask = { step, problems, reply: reply.text.slice(0, reaskReplyLimit) };
  return ok(new Jump(step, { ...state, reask }));
}
