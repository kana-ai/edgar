import {
  describeThrown,
  fence,
  fromPromise,
  fromThrowing,
  untrusted,
  type MountedTool,
  type Result,
} from '@edgar/core';
import { inputSha256, stopped } from '../port/process';
import type { Redact } from '../transcript/redact';
import type { ListedTool, ToolAnswer } from './protocol';

/** How much a session's desk does: the calls a session may make, how long one may take, and the bytes one may answer. */
export interface DeskLimits {
  readonly calls: number;
  readonly milliseconds: number;
  readonly bytes: number;
}

/** The limits of every session's desk. */
export const deskLimits: DeskLimits = { calls: 30, milliseconds: 20_000, bytes: 32_768 };

/** One call as it is recorded: its tool, its input's hash, how it ended, how much it answered and how long it took; never its input or its answer. A crash is a bug in the tool, and `reason` says what it threw. */
export interface DeskCall {
  readonly tool: string;
  readonly inputSha256: string;
  readonly outcome: 'answered' | 'failed' | 'refused' | 'timed_out' | 'cancelled' | 'crashed';
  readonly bytes: number;
  readonly milliseconds: number;
  readonly reason?: string;
}

/** A session's desk: whether a caller's key is the session's, the tools it holds as its agent is told of them, and the run of one call on the host, which answers whatever the tool does. */
export interface Desk {
  readonly admits: (key: string) => boolean;
  readonly tools: readonly ListedTool[];
  readonly run: (
    tool: string,
    input: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ) => Promise<ToolAnswer>;
}

/** What a session's desk holds: its tools, whether a caller's key is the session's, the redactor of everything that goes in and out, where its calls are recorded, and its limits. */
export interface DeskOptions {
  readonly tools: readonly MountedTool[];
  readonly admits: (key: string) => boolean;
  readonly redact: Redact;
  readonly record: (call: DeskCall) => void;
  readonly limits: DeskLimits;
}

/** How one call ended: its answer, and what is recorded of it. */
interface Ended {
  readonly answer: ToolAnswer;
  readonly outcome: DeskCall['outcome'];
  readonly reason?: string;
}

/**
 * Ends a call with one of the desk's own sentences.
 * @param outcome How it ended.
 * @param text The sentence the agent reads.
 * @param reason What is recorded beside it.
 * @returns The ended call.
 */
function ended(outcome: DeskCall['outcome'], text: string, reason?: string): Ended {
  return { answer: { ok: false, text }, outcome, ...(reason === undefined ? {} : { reason }) };
}

/**
 * Tells whether an input holds a secret the workspace knows or a text shaped like a key, so it never leaves for a vendor; an encoded secret is not seen.
 * @param redact The redactor.
 * @param input The input.
 * @returns Whether it does.
 */
function holdsSecret(redact: Redact, input: Readonly<Record<string, unknown>>): boolean {
  return JSON.stringify(redact(input)) !== JSON.stringify(input);
}

/**
 * Writes what a tool answered as redacted, clipped text that grants no authority.
 * @param options The desk.
 * @param tool The tool.
 * @param value The value, or a failure's message.
 * @returns The fenced text, or why the value is not JSON.
 */
function fenced(options: DeskOptions, tool: string, value: unknown): Result<string, string> {
  const clean = options.redact(value);
  const text = fromThrowing(
    () => (typeof clean === 'string' ? clean : (JSON.stringify(clean) ?? 'nothing')),
    describeThrown,
  );
  if (!text.ok) return text;
  const block = fence(untrusted(text.value), tool, { maxBytes: options.limits.bytes });
  return { ok: true, value: block };
}

/**
 * Runs a tool within its time, not waiting for one that ignores its signal.
 * @param options The desk.
 * @param tool The tool.
 * @param input The input, which the tool parses.
 * @param signal Cancels the call.
 * @returns How it ended.
 */
async function runTool(
  options: DeskOptions,
  tool: MountedTool,
  input: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<Ended> {
  const either = AbortSignal.any([signal, AbortSignal.timeout(options.limits.milliseconds)]);
  const ran = await Promise.race([
    fromPromise(async () => tool.run(input, { signal: either }), describeThrown),
    stopped(either),
  ]);
  if (ran === 'stopped')
    return signal.aborted
      ? ended('cancelled', 'The call was cancelled.')
      : ended('timed_out', 'The tool did not answer in time.');
  if (!ran.ok) return ended('crashed', 'The tool failed.', ran.error);
  const { value } = ran;
  const text = fenced(options, tool.name, value.ok ? value.value : value.error.message);
  if (!text.ok) return ended('crashed', 'The tool failed.', text.error);
  return {
    answer: { ok: value.ok, text: text.value },
    outcome: value.ok ? 'answered' : 'failed',
  };
}

/**
 * Runs one call, or refuses it: a tool the session does not hold, a call past the session's count, or an input that holds a secret.
 * @param options The desk.
 * @param made How many calls the session has made, this one included.
 * @param call The tool's name and its input.
 * @param signal Cancels the call.
 * @returns How it ended.
 */
async function runOrRefuse(
  options: DeskOptions,
  made: number,
  call: { readonly name: string; readonly input: Readonly<Record<string, unknown>> },
  signal: AbortSignal,
): Promise<Ended> {
  const { calls } = options.limits;
  const tool = options.tools.find((held) => held.name === call.name);
  if (tool === undefined) return ended('refused', 'This session holds no such tool.');
  if (made > calls)
    return ended('refused', `This session may make ${calls} such calls; none is left.`);
  if (holdsSecret(options.redact, call.input))
    return ended('refused', 'The input holds a secret, so the call was not made.');
  return runTool(options, tool, call.input, signal);
}

/**
 * Opens a session's desk, which runs the tools the session holds on the host, where their credentials stay, and records every call; everything a tool says is redacted, clipped and fenced.
 * @param options The tools, the check of a caller's key, the redactor, the record and the limits.
 * @returns The desk.
 */
export function openDesk(options: DeskOptions): Desk {
  let made = 0;
  return {
    admits: options.admits,
    tools: options.tools.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    })),
    run: async (name, input, signal) => {
      const began = performance.now();
      made += 1;
      const end = await runOrRefuse(options, made, { name, input }, signal);
      options.record({
        tool: name,
        inputSha256: inputSha256(input),
        outcome: end.outcome,
        bytes: Buffer.byteLength(end.answer.text),
        milliseconds: Math.round(performance.now() - began),
        ...(end.reason === undefined ? {} : { reason: end.reason }),
      });
      return end.answer;
    },
  };
}
