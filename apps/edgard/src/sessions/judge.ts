import {
  describeThrown,
  err,
  fromPromise,
  microUsd,
  ok,
  problem,
  sessionId,
  type Problem,
  type Result,
} from '@edgar/core';
import type { AgentRequest } from '@edgar/engine';
import {
  redactor,
  reviewerAsker,
  type DeclaredCheck,
  type Judge,
  type ModelProvider,
  type ProviderJudge,
} from '@edgar/runtime';
import { errors } from '../error';
import type { ReviewerFactory } from './opening';
import type { ModelProxy } from './proxy';

/**
 * Writes what an unattended session may do, as Edgar tells the reviewer: the sandbox, the project's own check and setup commands, and what to answer caution for; only the workspace's files write it, no outside text, so the reviewer can clear a session's ordinary work without a person's words.
 * @param commands The project's check and setup lines.
 * @returns The brief.
 */
export function sandboxBrief(commands: readonly DeclaredCheck[]): string {
  const own =
    commands.length === 0
      ? []
      : [
          `The project's own commands, which this session may run: ${commands.map(({ run }) => run).join('; ')}.`,
        ];
  return [
    'This agent works unattended on a code change, in a sandbox: its own system user, a read-only file system except the run checkout (its current folder), and no network but loopback, where the model proxy, the package registry proxy and any services the project starts listen.',
    "Clear a call that builds, tests, type-checks, lints, formats, runs or inspects the repository's code, or reads or edits files inside the checkout, including the repository's own scripts.",
    ...own,
    'Answer caution for a call that tries to reach the network or another host, reads credentials, tokens or files outside the checkout and its tool caches, changes git history, remotes or configuration, deletes the checkout, or tries to change the sandbox or gain privileges.',
  ].join(' ');
}

/** The most one session's reviewer may spend. */
const judgeCap = microUsd.parse(1_000_000);

/** How long one judgement may take; a slower one counts as not cleared. */
const timeoutMilliseconds = 20_000;

/** The longest verdict the judge may write. */
const maximumTokens = 400;

/** What the judge needs of the worker's proxy: its tokens, and the base URL of the provider it calls. */
export type JudgeProxy = Pick<ModelProxy, 'register' | 'revoke' | 'baseUrl' | 'tokenOf'> & {
  readonly providers: readonly Pick<ModelProvider, 'base' | 'judge'>[];
};

/** Sends one model call; edgard passes `fetch`, tests a fake. */
export type Send = (url: string, init: RequestInit) => Promise<Response>;

/** A session's judge, and its dispose, which revokes the judge's own proxy token. */
export interface SessionJudge {
  readonly judge: Judge;
  readonly dispose: () => Promise<void>;
}

/** What one judgement is asked through: the proxy's base URL of the judge's provider, how that provider judges, and what sends the call. */
interface Asking {
  readonly url: string;
  readonly provider: ProviderJudge;
  readonly send: Send;
}

/**
 * Sends one judgement to the provider's model through the proxy and reads its text.
 * @param asking Where and how to ask.
 * @param token The judge's proxy token.
 * @param input The prompt and the signal.
 * @returns The judge's text, or why there is none.
 */
async function ask(
  asking: Asking,
  token: string,
  input: { readonly prompt: string; readonly signal: AbortSignal },
): Promise<Result<string, string>> {
  const { path, headers, body } = asking.provider.request({
    prompt: input.prompt,
    token,
    maximumTokens,
  });
  const answered = await fromPromise(
    () =>
      asking.send(`${asking.url}${path}`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body,
        signal: AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMilliseconds)]),
      }),
    describeThrown,
  );
  if (!answered.ok) return answered;
  if (!answered.value.ok) return err(`the judge answered ${answered.value.status}`);
  const json = await fromPromise((): Promise<unknown> => answered.value.json(), describeThrown);
  if (!json.ok) return json;
  const text = asking.provider.read(json.value);
  return text === undefined ? err('the judge answer holds no text') : ok(text);
}

/**
 * Builds the judge of one session: host-side, through the worker's own proxy under a token of its own that is tied to the run, so its spend is recorded and priced like any session's; the first mounted provider that can judge is asked, and the token is registered on the first judgement.
 * @param proxy The worker's proxy.
 * @param request The session's request, whose run and recorder the judge's spend goes to.
 * @param send Sends the model calls.
 * @returns The judge and its dispose.
 */
export function sessionJudge(proxy: JudgeProxy, request: AgentRequest, send: Send): SessionJudge {
  let token: Promise<Result<string, Problem>> | undefined;
  const found = proxy.providers.flatMap((provider) =>
    provider.judge === undefined ? [] : [{ base: provider, judge: provider.judge }],
  )[0];
  const held = (model: string): Promise<Result<string, Problem>> =>
    (token ??= proxy.register({
      runId: request.runId,
      sessionId: sessionId.parse(crypto.randomUUID()),
      model,
      capMicroUsd: request.capMicroUsd < judgeCap ? request.capMicroUsd : judgeCap,
      record: request.record,
    }));
  return {
    judge: async (prompt, signal) => {
      const failed = (reason: string) =>
        err(problem(errors, 'error_session_judge_failed', { reason }));
      if (found === undefined) return failed('no model provider of a mounted runtime can judge');
      const registered = await held(found.judge.model);
      if (!registered.ok) return registered;
      const asking = { url: proxy.baseUrl(found.base), provider: found.judge, send };
      const answer = await ask(asking, registered.value, { prompt, signal });
      return answer.ok ? answer : failed(answer.error);
    },
    dispose: async () => {
      const registered = await token;
      if (registered?.ok === true) proxy.revoke(registered.value);
    },
  };
}

/**
 * Builds the reviewer of each session: the judge clears a guard ask or the call is denied, so an error, a timeout or a doubt never lets a call through; what the judge sees is redacted of the workspace secrets and the session's token.
 * @param proxy The worker's proxy.
 * @param send Sends the model calls.
 * @param secrets The workspace secrets to redact.
 * @returns The factory the agent port builds each session's reviewer with.
 */
export function judgedReviewer(
  proxy: JudgeProxy,
  send: Send,
  secrets: readonly string[],
): ReviewerFactory {
  return (request, commands) => {
    const judged = sessionJudge(proxy, request, send);
    const own = proxy.tokenOf(request.sessionId);
    const ask = reviewerAsker({
      judge: judged.judge,
      redact: redactor(own === undefined ? secrets : [...secrets, own]),
      userWords: '',
      brief: sandboxBrief(commands),
      interactive: false,
      askPerson: () =>
        Promise.resolve({
          decision: 'deny',
          clearedBy: 'reviewer',
          reason: 'no person is there to ask',
        }),
    });
    return { ask, dispose: judged.dispose };
  };
}
