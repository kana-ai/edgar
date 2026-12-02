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
import { redactor, reviewerAsker, type Judge, type ModelProvider } from '@edgar/runtime';
import { z } from 'zod';
import { errors } from '../error';
import type { ReviewerFactory } from './opening';
import type { ModelProxy } from './proxy';

/**
 * What an unattended session may do, as Edgar tells the reviewer; no outside text writes it, so the reviewer can clear a session's ordinary work without a person's words.
 */
export const sandboxBrief = [
  'This agent works unattended on a code change, in a sandbox: its own system user, a read-only file system except the run checkout (its current folder), and no network except the model proxy.',
  "Clear a call that builds, tests, type-checks, lints, formats, runs or inspects the repository's code, or reads or edits files inside the checkout, including the repository's own scripts and tool chains such as go, cargo, bun, npm, pnpm, python and make.",
  'Answer caution for a call that tries to reach the network or another host, reads credentials, tokens or files outside the checkout and its tool caches, changes git history, remotes or configuration, deletes the checkout, or tries to change the sandbox or gain privileges.',
].join(' ');

/** The reviewer's model: small and quick, as it judges one tool call at a time. */
export const judgeModel = 'claude-haiku-5-5';

/**
 * The model provider the judge calls, among the providers of the mounted runtimes.
 * shortcut: the judge speaks one provider's API with a fixed model; give it a configured provider and model when a workspace mounts no Claude runtime.
 */
const judgeProvider = 'anthropic';

/** The most one session's reviewer may spend. */
const judgeCap = microUsd.parse(1_000_000);

/** How long one judgement may take; a slower one counts as not cleared. */
const timeoutMilliseconds = 20_000;

/** The longest verdict the judge may write. */
const maximumTokens = 400;

/** What the judge needs of the worker's proxy: its tokens, and the base URL of the provider it calls. */
export type JudgeProxy = Pick<ModelProxy, 'register' | 'revoke' | 'baseUrl' | 'tokenOf'> & {
  readonly providers: readonly Pick<ModelProvider, 'id' | 'base'>[];
};

/** Sends one model call; edgard passes `fetch`, tests a fake. */
export type Send = (url: string, init: RequestInit) => Promise<Response>;

/** A session's judge, and its dispose, which revokes the judge's own proxy token. */
export interface SessionJudge {
  readonly judge: Judge;
  readonly dispose: () => Promise<void>;
}

const Reply = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().max(20_000).optional() })).max(20),
});

/**
 * Sends one judgement to the model through the proxy and reads its text.
 * @param url The proxy's base URL of the judge's provider.
 * @param send Sends the call.
 * @param token The judge's proxy token.
 * @param input The prompt and the signal.
 * @returns The judge's text, or why there is none.
 */
async function ask(
  url: string,
  send: Send,
  token: string,
  input: { readonly prompt: string; readonly signal: AbortSignal },
): Promise<Result<string, string>> {
  const answered = await fromPromise(
    () =>
      send(`${url}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': token,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: judgeModel,
          max_tokens: maximumTokens,
          messages: [{ role: 'user', content: input.prompt }],
        }),
        signal: AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMilliseconds)]),
      }),
    describeThrown,
  );
  if (!answered.ok) return answered;
  if (!answered.value.ok) return err(`the judge answered ${answered.value.status}`);
  const body = await fromPromise(() => answered.value.json(), describeThrown);
  if (!body.ok) return body;
  const parsed = Reply.safeParse(body.value);
  if (!parsed.success) return err('the judge answer did not parse');
  const text = parsed.data.content.flatMap((part) =>
    part.type === 'text' && part.text !== undefined ? [part.text] : [],
  );
  return text.length === 0 ? err('the judge wrote nothing') : ok(text.join(''));
}

/**
 * Builds the judge of one session: host-side, through the worker's own proxy under a token of its own that is tied to the run, so its spend is recorded and priced like any session's; the token is registered on the first judgement.
 * @param proxy The worker's proxy.
 * @param request The session's request, whose run and recorder the judge's spend goes to.
 * @param send Sends the model calls.
 * @returns The judge and its dispose.
 */
export function sessionJudge(proxy: JudgeProxy, request: AgentRequest, send: Send): SessionJudge {
  let token: Promise<Result<string, Problem>> | undefined;
  const held = (): Promise<Result<string, Problem>> =>
    (token ??= proxy.register({
      runId: request.runId,
      sessionId: sessionId.parse(crypto.randomUUID()),
      model: judgeModel,
      capMicroUsd: request.capMicroUsd < judgeCap ? request.capMicroUsd : judgeCap,
      record: request.record,
    }));
  return {
    judge: async (prompt, signal) => {
      const provider = proxy.providers.find((entry) => entry.id === judgeProvider);
      const failed = (reason: string) =>
        err(problem(errors, 'error_session_judge_failed', { reason }));
      if (provider === undefined) return failed(`no mounted runtime calls ${judgeProvider}`);
      const registered = await held();
      if (!registered.ok) return registered;
      const url = proxy.baseUrl(provider);
      const answer = await ask(url, send, registered.value, { prompt, signal });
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
  return (request) => {
    const judged = sessionJudge(proxy, request, send);
    const own = proxy.tokenOf(request.sessionId);
    const ask = reviewerAsker({
      judge: judged.judge,
      redact: redactor(own === undefined ? secrets : [...secrets, own]),
      userWords: '',
      brief: sandboxBrief,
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
