import { err, fanOut, ok, type ProviderError, type Result } from '@edgar/core';
import { askGuard, guardReachable } from '../admission/client';
import { denied, type GuardAnswer, type GuardRequest } from '../admission/protocol';
import { defineRuntime, type RuntimeAdapter } from '../port/adapter';
import { failedOutcome, guardUnreachable, resumeUnsupported } from '../port/failure';
import { inputSha256, stopped } from '../port/process';
import { toolSummary } from '../port/summary';
import type { Runtime, RuntimeEvent, SessionSpec, TurnOutcome } from '../port/types';
import { turnText } from '../prompt/compose';
import type { PromptPrefix } from '../prompt/prefix';
import type { ToolDescriptor } from './tools';

/** One tool call the model asked for. */
export interface ToolCall {
  readonly callId: string;
  readonly tool: string;
  readonly input: Record<string, unknown>;
}

/** One message of the loop's conversation. */
export type LoopMessage =
  | { readonly role: 'user'; readonly content: string }
  | { readonly role: 'assistant'; readonly content: string; readonly calls: readonly ToolCall[] }
  | {
      readonly role: 'tool';
      readonly callId: string;
      readonly content: string;
      readonly failed: boolean;
    };

/** One answer of the model: its text and the tools it calls; the proxy records its usage, so the loop reports none. */
export interface ModelStep {
  readonly text: string;
  readonly calls: readonly ToolCall[];
}

/** One model request through the session's proxy. */
export type Model = (
  prefix: PromptPrefix,
  messages: readonly LoopMessage[],
  signal: AbortSignal,
) => Promise<Result<ModelStep, ProviderError>>;

/** The bounds of one turn: a limit is allowed, one over it ends the turn. */
export interface LoopLimits {
  readonly toolCalls: number;
  readonly events: number;
  readonly bytes: number;
  readonly stallMilliseconds: number;
}

/** What one turn of our own loop runs with. */
export interface LoopOptions {
  readonly prefix: PromptPrefix;
  readonly model: Model;
  readonly tools: readonly ToolDescriptor[];
  readonly admit: (request: GuardRequest, signal: AbortSignal) => Promise<GuardAnswer>;
  readonly limits: LoopLimits;
}

/** The counts one turn keeps; the loop is their only writer. */
interface Tally {
  bytes: number;
  toolCalls: number;
  readonly admitted: Set<string>;
}

/** One admitted call and what it resolved to. */
interface Admitted {
  readonly call: ToolCall;
  readonly tool: ToolDescriptor | undefined;
  readonly answer: GuardAnswer;
}

/** What running one call produced. */
interface Ran {
  readonly callId: string;
  readonly status: 'ok' | 'error' | 'outcome_unknown';
  readonly content: string;
}

/**
 * Asks the model once, giving up when it is silent for the stall time.
 * @param options The loop options.
 * @param messages The conversation.
 * @param signal Cancels the turn.
 * @returns The step, or `stopped` on a stall or a cancel.
 */
async function askModel(
  options: LoopOptions,
  messages: readonly LoopMessage[],
  signal: AbortSignal,
): Promise<Result<ModelStep, ProviderError> | 'stopped'> {
  const either = AbortSignal.any([signal, AbortSignal.timeout(options.limits.stallMilliseconds)]);
  return Promise.race([options.model(options.prefix, messages, either), stopped(either)]);
}

/**
 * Runs one admitted call; once the call starts it may have had an effect, so a cancel after that is `outcome_unknown`.
 * @param entry The admitted call.
 * @param signal Cancels the turn.
 * @returns What it produced.
 */
async function runCall(entry: Admitted, signal: AbortSignal): Promise<Ran> {
  const callId = entry.call.callId;
  if (entry.tool === undefined || entry.answer.decision === 'deny')
    return { callId, status: 'error', content: `denied: ${entry.answer.reason}` };
  if (signal.aborted)
    return { callId, status: 'error', content: 'not run: the turn was cancelled' };
  const result = await Promise.race([entry.tool.call(entry.call.input, signal), stopped(signal)]);
  if (result === 'stopped')
    return { callId, status: 'outcome_unknown', content: 'cancelled while running' };
  return result.ok
    ? { callId, status: 'ok', content: result.value }
    : { callId, status: 'error', content: result.error.message };
}

/**
 * Admits every call of a step before any of them runs; a call id is admitted once per turn.
 * @param options The loop options.
 * @param calls The calls.
 * @param tally The turn's counts.
 * @param signal Cancels the turn.
 * @returns The events, then the admitted calls.
 */
async function* admitCalls(
  options: LoopOptions,
  calls: readonly ToolCall[],
  tally: Tally,
  signal: AbortSignal,
): AsyncGenerator<RuntimeEvent, readonly Admitted[]> {
  const admitted: Admitted[] = [];
  for (const call of calls) {
    const tool = options.tools.find((candidate) => candidate.name === call.tool);
    const summary = toolSummary(call.input);
    yield {
      type: 'tool.requested',
      callId: call.callId,
      tool: call.tool,
      inputSha256: inputSha256(call.input),
      idempotent: tool?.readsOnly ?? false,
      ...(summary === undefined ? {} : { summary }),
    };
    const answer =
      tool === undefined
        ? denied('no such tool')
        : tally.admitted.has(call.callId)
          ? denied('this call was already admitted')
          : await options.admit(
              { callId: call.callId, tool: call.tool, input: call.input },
              signal,
            );
    tally.admitted.add(call.callId);
    yield {
      type: 'tool.decided',
      callId: call.callId,
      decision: answer.decision,
      clearedBy: answer.clearedBy,
    };
    admitted.push({ call, tool, answer });
  }
  return admitted;
}

/** How many read-only calls of one step run at once. */
const readsAtOnce = 8;

/**
 * Runs a step's calls: at most eight at once only when every one reads only, otherwise one by one; reads still running at the stall time end unknown, and those not started then do not run.
 * @param admitted The admitted calls.
 * @param limits The turn's bounds; the stall time bounds the reads.
 * @param signal Cancels the turn.
 * @returns What each produced, in order.
 */
async function runCalls(
  admitted: readonly Admitted[],
  limits: LoopLimits,
  signal: AbortSignal,
): Promise<readonly Ran[]> {
  const ran: Ran[] = [];
  if (!admitted.every((entry) => entry.tool?.readsOnly === true)) {
    for (const entry of admitted) ran.push(await runCall(entry, signal));
    return ran;
  }
  const bounds = { limit: readsAtOnce, signal, timeoutMilliseconds: limits.stallMilliseconds };
  const all = await fanOut(admitted, bounds, async (entry, index, joined) => {
    const one = await runCall(entry, joined);
    ran[index] = one;
    return ok(one);
  });
  if (all.ok) return all.value;
  const content =
    all.error.code === 'cancelled'
      ? 'not run: the turn was cancelled'
      : 'not run: the calls ran out of time';
  return admitted.map(
    (entry, index) => ran[index] ?? { callId: entry.call.callId, status: 'error', content },
  );
}

/**
 * Plays one model step and its tools.
 * @param options The loop options.
 * @param messages The conversation; the loop is its only writer.
 * @param tally The turn's counts.
 * @param signal Cancels the turn.
 * @returns The events, then the outcome, or null to ask the model again.
 */
async function* step(
  options: LoopOptions,
  messages: LoopMessage[],
  tally: Tally,
  signal: AbortSignal,
): AsyncGenerator<RuntimeEvent, TurnOutcome | null> {
  const reply = await askModel(options, messages, signal);
  if (signal.aborted) return 'cancelled';
  if (reply === 'stopped') return 'failed';
  if (!reply.ok) return failedOutcome(reply.error);
  const answer = reply.value;
  if (answer.text !== '') yield { type: 'model.text', text: answer.text };
  tally.bytes += Buffer.byteLength(answer.text);
  tally.toolCalls += answer.calls.length;
  messages.push({ role: 'assistant', content: answer.text, calls: answer.calls });
  if (tally.bytes > options.limits.bytes) return 'output_incomplete';
  if (answer.calls.length === 0) return 'completed';
  if (tally.toolCalls > options.limits.toolCalls) return 'failed';
  const admitted = yield* admitCalls(options, answer.calls, tally, signal);
  for (const ran of await runCalls(admitted, options.limits, signal)) {
    if (
      admitted.some(
        (entry) => entry.call.callId === ran.callId && entry.answer.decision === 'allow',
      )
    )
      yield { type: 'tool.result', callId: ran.callId, status: ran.status, artifact: null };
    tally.bytes += Buffer.byteLength(ran.content);
    messages.push({
      role: 'tool',
      callId: ran.callId,
      content: ran.content,
      failed: ran.status !== 'ok',
    });
  }
  if (signal.aborted) return 'cancelled';
  return tally.bytes > options.limits.bytes ? 'output_incomplete' : null;
}

/**
 * Runs one turn of our own loop: model, admission, tools, until the model stops calling tools or a bound is hit.
 * @param options The loop options.
 * @param messages The conversation, the new user message already last; the loop appends to it.
 * @param signal Cancels the turn.
 * @returns The events; exactly one `turn.ended`, last.
 */
export async function* runTurn(
  options: LoopOptions,
  messages: LoopMessage[],
  signal: AbortSignal,
): AsyncGenerator<RuntimeEvent> {
  const tally: Tally = { bytes: 0, toolCalls: 0, admitted: new Set() };
  let events = 0;
  let outcome: TurnOutcome | null = signal.aborted ? 'cancelled' : null;
  while (outcome === null) {
    const steps = step(options, messages, tally, signal);
    let next = await steps.next();
    while (!next.done && events < options.limits.events) {
      events += 1;
      yield next.value;
      next = await steps.next();
    }
    if (!next.done) await steps.return(null);
    outcome = signal.aborted ? 'cancelled' : next.done ? next.value : 'failed';
  }
  closeCalls(
    messages,
    outcome === 'cancelled' ? 'not run: the turn was cancelled' : 'not run: limit reached',
  );
  yield { type: 'turn.ended', outcome };
}

/**
 * Answers every call of the last model message that has no result yet, so the next turn starts from a whole conversation.
 * @param messages The conversation; the loop is its only writer.
 * @param reason The result text of a call that never ran.
 * @returns Nothing.
 */
function closeCalls(messages: LoopMessage[], reason: string): void {
  const last = messages.findLastIndex((message) => message.role === 'assistant');
  const assistant = messages[last];
  if (assistant?.role !== 'assistant') return;
  const answered = new Set(
    messages
      .slice(last + 1)
      .flatMap((message) => (message.role === 'tool' ? [message.callId] : [])),
  );
  for (const call of assistant.calls)
    if (!answered.has(call.callId))
      messages.push({ role: 'tool', callId: call.callId, content: reason, failed: true });
}

/** How the edgar runtime is wired. */
export interface EdgarRuntimeOptions {
  readonly model: Model;
  readonly tools: (spec: SessionSpec, signal: AbortSignal) => readonly ToolDescriptor[];
  readonly limits: LoopLimits;
  readonly askTimeoutMilliseconds: number;
}

/** Our own runtime's capabilities: every call through the guard, and no resume, as its messages live only in memory. */
const edgarCapabilities = { resume: false, preToolHook: true, osSandboxOnly: false };

/**
 * Builds our own runtime: an in-process loop whose every tool call goes through the session's guard; it refuses to resume, as its messages live only in memory and a crash loses them.
 * @param options The model, the tools of a session given the session's signal, which disposal aborts, the bounds and the guard timeout.
 * @returns The runtime.
 */
function edgarLoop(options: EdgarRuntimeOptions): Runtime {
  return {
    name: 'edgar',
    capabilities: edgarCapabilities,
    start: async (spec) => {
      if (spec.resume) return err(resumeUnsupported('edgar', spec.sessionId));
      if (!(await guardReachable(spec.guardSocket)))
        return err(guardUnreachable('edgar', spec.sessionId, spec.guardSocket));
      const session = new AbortController();
      const messages: LoopMessage[] = [];
      const loop: LoopOptions = {
        prefix: spec.prefix,
        model: options.model,
        tools: options.tools(spec, session.signal),
        admit: (request) => askGuard(spec.guardSocket, request, options.askTimeoutMilliseconds),
        limits: options.limits,
      };
      return ok({
        id: spec.sessionId,
        turn: (input, signal) => {
          messages.push({ role: 'user', content: turnText(input) });
          return runTurn(loop, messages, AbortSignal.any([signal, session.signal]));
        },
        [Symbol.asyncDispose]: () => {
          session.abort();
          return Promise.resolve();
        },
      });
    },
  };
}

/**
 * Defines our own runtime, built in: it runs in process, so it needs nothing from the host.
 * @param options The model, the tools of a session given the session's signal, the bounds and the guard timeout.
 * @returns The defined runtime.
 */
export function edgarRuntime(options: EdgarRuntimeOptions): RuntimeAdapter {
  return defineRuntime({
    name: 'edgar',
    capabilities: edgarCapabilities,
    create: () => ok(edgarLoop(options)),
  });
}
