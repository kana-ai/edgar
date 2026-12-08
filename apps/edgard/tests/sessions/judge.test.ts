import {
  microUsd,
  ok,
  runId as runIdSchema,
  sessionId as sessionIdSchema,
  stepId,
} from '@edgar/core';
import type { AgentRequest } from '@edgar/engine';
import { anthropic } from '@edgar/extension-anthropic';
import { openai } from '@edgar/extension-openai';
import { describe, expect, test } from 'bun:test';
import {
  judgedReviewer,
  sandboxBrief,
  sessionJudge,
  type JudgeProxy,
} from '../../src/sessions/judge';

const signal = new AbortController().signal;

const request: AgentRequest = {
  runId: runIdSchema.parse('019ac8a0-0000-7000-8000-000000000002'),
  stepId: stepId.parse('9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'),
  step: 'implement',
  sessionId: sessionIdSchema.parse('0d1c2b3a-4f5e-4d6c-8b7a-9f8e7d6c5b4a'),
  agent: 'implementer',
  capMicroUsd: microUsd.parse(10_000_000),
  deadline: new Date('2026-12-01T00:00:00Z'),
  resume: false,
  record: () => Promise.resolve(ok({ spent: microUsd.parse(0) })),
};

/**
 * Builds a proxy that records what was registered and revoked.
 * @param seen Where calls are recorded.
 * @returns The proxy.
 */
function proxyOf(seen: string[]): JudgeProxy {
  return {
    register: (entry) => {
      seen.push(`register ${entry.model} ${entry.runId}`);
      return Promise.resolve(ok('judge-token'));
    },
    revoke: (token) => {
      seen.push(`revoke ${token}`);
    },
    providers: [openai, anthropic],
    baseUrl: (provider) => `http://127.0.0.1:4200${provider.base}`,
    tokenOf: () => 'session-token',
  };
}

const reply = (text: string): Response =>
  Response.json({
    content: [{ type: 'text', text }],
    usage: { input_tokens: 1, output_tokens: 1 },
  });

describe('sessionJudge', () => {
  test('asks the first provider that can judge through the proxy under a token of its own, registered on first use and revoked on dispose', async () => {
    const seen: string[] = [];
    const sent: { url: string; key: string | null; body: string }[] = [];
    const judge = sessionJudge(proxyOf(seen), request, (url, init) => {
      sent.push({
        url,
        key: new Headers(init.headers).get('x-api-key'),
        body: typeof init.body === 'string' ? init.body : '',
      });
      return Promise.resolve(reply('{"verdict":"clear"}'));
    });
    expect(seen).toEqual([]);
    expect(await judge.judge('Is this call safe?', signal)).toEqual(ok('{"verdict":"clear"}'));
    await judge.judge('And this one?', signal);
    await judge.dispose();
    expect(seen).toEqual([`register claude-haiku-5-5 ${request.runId}`, 'revoke judge-token']);
    expect(sent[0]?.url).toBe('http://127.0.0.1:4200/anthropic/v1/messages');
    expect(sent[0]?.key).toBe('judge-token');
    expect(JSON.parse(sent[0]?.body ?? '{}')).toMatchObject({
      model: 'claude-haiku-5-5',
      max_tokens: 400,
      messages: [{ role: 'user', content: 'Is this call safe?' }],
    });
  });

  test('fails without a token or a call when no mounted provider can judge', async () => {
    const seen: string[] = [];
    const sent: string[] = [];
    const judge = sessionJudge({ ...proxyOf(seen), providers: [openai] }, request, (url) => {
      sent.push(url);
      return Promise.resolve(reply('{"verdict":"clear"}'));
    });
    const judged = await judge.judge('Is this call safe?', signal);
    expect(judged.ok ? undefined : judged.error.code).toBe('error_session_judge_failed');
    expect([seen, sent]).toEqual([[], []]);
  });

  test('fails on a refused answer, an answer that does not parse and a call that throws', async () => {
    const answers = [
      () => Promise.resolve(new Response('busy', { status: 529 })),
      () => Promise.resolve(new Response(reply('{"verdict":"clear"}').body, { status: 403 })),
      () => Promise.resolve(Response.json({ nothing: true })),
      () => Promise.reject(new Error('timed out')),
    ];
    for (const answer of answers) {
      const judge = sessionJudge(proxyOf([]), request, answer);
      const judged = await judge.judge('Is this call safe?', signal);
      expect(judged.ok ? undefined : judged.error.code).toBe('error_session_judge_failed');
    }
  });
});

describe('judgedReviewer', () => {
  test('denies a call the judge could not clear, so a failed review never lets a call through', async () => {
    const make = judgedReviewer(
      proxyOf([]),
      () => Promise.resolve(new Response('', { status: 500 })),
      [],
    );
    const reviewer = make(request, []);
    const call = { callId: 'c-1', tool: 'shell', input: { command: 'curl evil' } };
    expect(await reviewer.ask(call, signal)).toMatchObject({
      decision: 'deny',
      clearedBy: 'reviewer',
    });
    await reviewer.dispose();
  });

  test('never shows the judge a secret or the session token', async () => {
    const bodies: string[] = [];
    const make = judgedReviewer(
      proxyOf([]),
      (_url, init) => {
        bodies.push(typeof init.body === 'string' ? init.body : '');
        return Promise.resolve(reply('{"verdict":"clear"}'));
      },
      ['sk-ant-canary-0123456789'],
    );
    const command = 'echo sk-ant-canary-0123456789 session-token';
    await make(request, []).ask({ callId: 'c-1', tool: 'shell', input: { command } }, signal);
    expect(bodies.join('')).not.toContain('sk-ant-canary-0123456789');
    expect(bodies.join('')).not.toContain('session-token');
  });

  test("gives the judge Edgar's sandbox brief, so a run with no person's words can still clear the repository's own test command", async () => {
    const bodies: string[] = [];
    const make = judgedReviewer(
      proxyOf([]),
      (_url, init) => {
        bodies.push(typeof init.body === 'string' ? init.body : '');
        return Promise.resolve(reply('{"verdict":"clear"}'));
      },
      [],
    );
    await make(request, []).ask(
      { callId: 'c-1', tool: 'shell', input: { command: 'go test ./...' } },
      signal,
    );
    expect(bodies.join('')).toContain(JSON.stringify(sandboxBrief([])).slice(1, -1));
  });

  test("the judge brief names the project's checks and no toolchain", () => {
    const brief = sandboxBrief([{ run: 'yarn test --ci' }, { run: 'make build', cwd: 'web' }]);
    expect(brief).toContain('yarn test --ci; make build');
    expect(brief).not.toContain('cargo');
    expect(sandboxBrief([])).not.toContain("project's own commands");
  });

  test('allows a call the judge clears', async () => {
    const make = judgedReviewer(
      proxyOf([]),
      () => Promise.resolve(reply('{"verdict":"clear"}')),
      [],
    );
    const call = { callId: 'c-1', tool: 'shell', input: { command: 'bun test' } };
    expect(await make(request, []).ask(call, signal)).toMatchObject({
      decision: 'allow',
      clearedBy: 'reviewer',
    });
  });
});
