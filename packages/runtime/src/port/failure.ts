import {
  err,
  ok,
  type Problem,
  problem,
  type MappingRow,
  type Result,
  type ProviderError,
  type Progress,
  type Retry,
} from '@edgar/core';
import { errors } from '../error';
import { redactor } from '../transcript/redact';

/** The most characters of vendor text a failure or a failed tool's result keeps, the ellipsis included. */
const excerptLimit = 500;

const scrub = redactor([]);

/**
 * Keeps a short, redacted excerpt of vendor text so a person can see why something failed: key shapes and bearer values redacted before the cut, whitespace folded, cut to 500 characters with an ellipsis.
 * @param text The vendor's text.
 * @returns The excerpt, or undefined when the text holds nothing.
 */
export function vendorExcerpt(text: string): string | undefined {
  const line = String(scrub(text)).replace(/\s+/g, ' ').trim();
  if (line === '') return undefined;
  return line.length > excerptLimit ? `${line.slice(0, excerptLimit - 1)}…` : line;
}

/** The codes a runtime returns from `start` or ends a turn with. */
export type RuntimeErrorCode =
  | 'error_guard_unreachable'
  | 'error_runtime_unauthenticated'
  | 'error_runtime_rate_limited'
  | 'error_runtime_overloaded'
  | 'error_runtime_refused'
  | 'error_runtime_context_too_long'
  | 'error_runtime_setup_failed'
  | 'error_runtime_binary_missing'
  | 'error_runtime_version_unsupported'
  | 'error_runtime_read_only'
  | 'error_runtime_resume_unsupported'
  | 'error_runtime_conversation_lost'
  | 'error_runtime_budget_stopped'
  | 'error_runtime_silent'
  | 'error_runtime_timed_out'
  | 'error_runtime_unexpected';

/** Where a runtime failure happened and what it carried. */
export interface FailureContext {
  readonly runtime: string;
  readonly operation: string;
  readonly retry: Retry;
  readonly progress: Progress;
  readonly vendorCode: string | undefined;
  readonly cause: unknown;
}

/**
 * Builds the provider error a session's guard socket gives when it does not answer.
 * @param runtime The runtime that refused to start.
 * @param session The session id.
 * @param socket The socket path.
 * @returns The permanent, unsent failure.
 */
export function guardUnreachable(runtime: string, session: string, socket: string): ProviderError {
  return {
    ...problem(errors, 'error_guard_unreachable', { session, socket }),
    retry: 'permanent',
    progress: 'not_sent',
    provider: runtime,
    operation: 'start',
    vendorCode: undefined,
    target: undefined,
    cause: undefined,
  };
}

/**
 * Builds the failure of a turn whose session sent no event for the silence limit; the turn is tried again, resuming the session.
 * @param runtime The runtime.
 * @param minutes The silence limit.
 * @returns The temporary failure of a sent turn with no answer.
 */
export function sessionSilent(runtime: string, minutes: number): ProviderError {
  return {
    ...problem(errors, 'error_runtime_silent', { runtime, minutes: String(minutes) }),
    retry: 'temporary',
    progress: 'sent_without_answer',
    provider: runtime,
    operation: 'turn',
    vendorCode: undefined,
    target: undefined,
    cause: undefined,
  };
}

/**
 * Builds the failure of a resumed turn whose runtime no longer has the session's conversation; the step starts a new session with its task.
 * @param runtime The runtime.
 * @returns The permanent, refused failure.
 */
export function conversationLost(runtime: string): ProviderError {
  return {
    ...problem(errors, 'error_runtime_conversation_lost', { runtime }),
    retry: 'permanent',
    progress: 'refused',
    provider: runtime,
    operation: 'turn',
    vendorCode: undefined,
    target: undefined,
    cause: undefined,
  };
}

/**
 * Builds the failure of a turn that ran past its step's timeout; the step fails, as running it again would take as long.
 * @param runtime The runtime.
 * @param step The step.
 * @param minutes The step's timeout.
 * @returns The permanent failure of a sent turn with no answer.
 */
export function stepTimedOut(runtime: string, step: string, minutes: number): ProviderError {
  return {
    ...problem(errors, 'error_runtime_timed_out', { step, minutes: String(minutes) }),
    retry: 'permanent',
    progress: 'sent_without_answer',
    provider: runtime,
    operation: 'turn',
    vendorCode: undefined,
    target: step,
    cause: undefined,
  };
}

/**
 * Builds the failure of a turn whose command line is past what Linux takes; the process is never started.
 * @param runtime The runtime's program.
 * @param part Which part is too large: one argument, or the whole command.
 * @param bytes Its size.
 * @param limit The most bytes Linux takes for it.
 * @returns The permanent, unsent failure.
 */
export function commandTooLarge(
  runtime: string,
  part: 'one argument' | 'the whole command',
  bytes: number,
  limit: number,
): ProviderError {
  return {
    ...problem(errors, 'error_runtime_command_too_large', {
      part,
      bytes: String(bytes),
      limit: String(limit),
    }),
    retry: 'permanent',
    progress: 'not_sent',
    provider: runtime,
    operation: 'turn',
    vendorCode: undefined,
    target: undefined,
    cause: undefined,
  };
}

/**
 * Builds the failure of a runtime whose program is not installed.
 * @param runtime The runtime.
 * @param binary The program.
 * @param cause The spawn error, if any.
 * @returns The permanent, unsent failure.
 */
export function binaryMissing(runtime: string, binary: string, cause: unknown): ProviderError {
  return {
    ...problem(errors, 'error_runtime_binary_missing', { runtime, binary }),
    retry: 'permanent',
    progress: 'not_sent',
    provider: runtime,
    operation: 'start',
    vendorCode: undefined,
    target: binary,
    cause,
  };
}

/**
 * Builds the failure of a session whose sandbox cannot be built; a policy is refused, never weakened.
 * @param runtime The runtime.
 * @param cause The sandbox problem.
 * @returns The permanent, unsent failure, carrying the sandbox problem's code.
 */
export function sandboxRefused(runtime: string, cause: Problem): ProviderError {
  return {
    ...cause,
    retry: 'permanent',
    progress: 'not_sent',
    provider: runtime,
    operation: 'start',
    vendorCode: undefined,
    target: undefined,
    cause: undefined,
  };
}

/**
 * Builds the failure of a runtime whose program is older than the pinned version.
 * @param runtime The runtime.
 * @param binary The program.
 * @param found The version it reported.
 * @param expected The pinned version.
 * @returns The permanent, unsent failure.
 */
export function versionUnsupported(
  runtime: string,
  binary: string,
  found: string,
  expected: string,
): ProviderError {
  return {
    ...problem(errors, 'error_runtime_version_unsupported', { runtime, binary, found, expected }),
    retry: 'permanent',
    progress: 'not_sent',
    provider: runtime,
    operation: 'start',
    vendorCode: found,
    target: binary,
    cause: undefined,
  };
}

/**
 * Builds the failure of a runtime that cannot admit tool calls one by one and so refuses a session that writes.
 * @param runtime The runtime.
 * @param agent The agent that asks to write.
 * @returns The permanent, unsent failure.
 */
export function readOnlyOnly(runtime: string, agent: string): ProviderError {
  return {
    ...problem(errors, 'error_runtime_read_only', { runtime, agent }),
    retry: 'permanent',
    progress: 'not_sent',
    provider: runtime,
    operation: 'start',
    vendorCode: undefined,
    target: agent,
    cause: undefined,
  };
}

/**
 * Builds the failure of a runtime asked to resume a session it cannot continue.
 * @param runtime The runtime.
 * @param session The session it was asked to resume.
 * @returns The permanent, unsent failure.
 */
export function resumeUnsupported(runtime: string, session: string): ProviderError {
  return {
    ...problem(errors, 'error_runtime_resume_unsupported', { runtime }),
    retry: 'permanent',
    progress: 'not_sent',
    provider: runtime,
    operation: 'start',
    vendorCode: undefined,
    target: session,
    cause: undefined,
  };
}

/**
 * Compares two dotted versions numerically.
 * @param left One version.
 * @param right The other.
 * @returns Negative, zero or positive.
 */
export function compareVersions(left: string, right: string): number {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  const index = a.findIndex((part, at) => part !== (b[at] ?? 0));
  return index === -1 ? 0 : (a[index] ?? 0) - (b[index] ?? 0);
}

/**
 * Checks a program's version output against the pinned minimum.
 * @param runtime The runtime.
 * @param binary The program.
 * @param output What `--version` printed.
 * @param minimum The oldest version the adapter is tested against.
 * @returns Nothing, or `error_runtime_version_unsupported`.
 */
export function checkVersion(
  runtime: string,
  binary: string,
  output: string,
  minimum: string,
): Result<void, ProviderError> {
  const found = /\b(\d+\.\d+\.\d+)\b/.exec(output)?.[1];
  if (found !== undefined && compareVersions(found, minimum) >= 0) return ok(undefined);
  return err(versionUnsupported(runtime, binary, found ?? output.trim().slice(0, 40), minimum));
}

/** One row of a CLI runtime's mapping table: the CLI gives no code, so the row matches captured text. */
export interface TextRow extends MappingRow<ClassifiedCode> {
  readonly pattern: RegExp;
}

/** The codes a text row may classify to. */
export type ClassifiedCode =
  | 'error_runtime_budget_stopped'
  | 'error_runtime_unauthenticated'
  | 'error_runtime_rate_limited'
  | 'error_runtime_overloaded'
  | 'error_runtime_refused'
  | 'error_runtime_context_too_long'
  | 'error_runtime_setup_failed'
  | 'error_runtime_unexpected';

/**
 * Classifies a CLI runtime's failure text by its mapping table; anything unmatched is unexpected and permanent.
 * @param runtime The runtime.
 * @param operation The operation that failed.
 * @param table The runtime's rows, in order.
 * @param text The failure text the CLI printed.
 * @returns The provider error, keeping the first 200 characters of the text as the vendor code and a redacted excerpt of it in the message.
 */
export function classifyText(
  runtime: string,
  operation: string,
  table: readonly TextRow[],
  text: string,
): ProviderError {
  const row = table.find((candidate) => candidate.pattern.test(text));
  const fallback: MappingRow<ClassifiedCode> = {
    code: 'error_runtime_unexpected',
    retry: 'permanent',
    progress: 'bad_answer',
  };
  const chosen = row ?? fallback;
  const failure = runtimeFailure(chosen.code, {
    runtime,
    operation,
    retry: chosen.retry,
    progress: chosen.progress,
    vendorCode: text.slice(0, 200),
    cause: undefined,
  });
  const said = vendorExcerpt(text);
  return said === undefined
    ? failure
    : { ...failure, message: `${failure.message} ${runtime} said: ${said}` };
}

/**
 * Builds a classified runtime failure with no placeholders beyond the runtime name.
 * @param code The catalog code.
 * @param context Where it happened and what it carried.
 * @returns The provider error.
 */
export function runtimeFailure(
  code:
    | 'error_runtime_budget_stopped'
    | 'error_runtime_unauthenticated'
    | 'error_runtime_rate_limited'
    | 'error_runtime_overloaded'
    | 'error_runtime_refused'
    | 'error_runtime_context_too_long'
    | 'error_runtime_setup_failed'
    | 'error_runtime_unexpected',
  context: FailureContext,
): ProviderError {
  return {
    ...problem(errors, code, { runtime: context.runtime }),
    retry: context.retry,
    progress: context.progress,
    provider: context.runtime,
    operation: context.operation,
    vendorCode: context.vendorCode,
    target: undefined,
    cause: context.cause,
  };
}

/** The rows every CLI runtime shares: the proxy's own refusal at the spending cap. */
export const proxyRows: readonly TextRow[] = [
  {
    pattern: /budget_stopped/,
    code: 'error_runtime_budget_stopped',
    retry: 'permanent',
    progress: 'refused',
  },
];

/**
 * Names how a failed turn ended: the proxy's cap refusal is `budget_stopped`, anything else `failed`.
 * @param failure The failure.
 * @returns The turn outcome.
 */
export function failedOutcome(failure: ProviderError): 'budget_stopped' | 'failed' {
  return failure.code === 'error_runtime_budget_stopped' ? 'budget_stopped' : 'failed';
}
