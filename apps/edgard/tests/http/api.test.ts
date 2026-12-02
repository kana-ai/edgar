import { WorkspaceFile } from '@edgar/configuration';
import { defineExtension, err, memberId, ok, type Authentication } from '@edgar/core';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { createFindToken, createTokenAuthentication } from '../../src/handlers/tokens';
import { authenticationsOf, endpointsOf, startApi } from '../../src/http/api';
import { createLimiter } from '../../src/http/rate';
import { unreachableDatabase } from '../handlers/seed';

const logger = { log: () => undefined };
const member = '0195f0a0-0000-7000-8000-000000000001';
const roles = { workspace: 'viewer', projects: new Map() } as const;
const context = { environment: {}, fetch: async () => new Response(null) };
const accepting: Authentication = async () => ok({ subject: 's', email: 'one@example.com' });

const signIn = defineExtension({
  name: 'sign-in',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({ SIGN_IN_KEY: z.string().min(1) }),
  authentication: () => accepting,
});

const workspace = {
  root: '/nowhere',
  file: WorkspaceFile.parse({ workspace: { name: 'demo' } }),
  projects: [],
};

describe('the API wiring', () => {
  it('builds the sign-in of each mount that has one, in mount order', () => {
    const built = authenticationsOf([signIn()], { ...context, environment: { SIGN_IN_KEY: 'k' } });
    expect(built.ok ? built.value : []).toEqual([accepting]);
  });

  it('refuses a sign-in that cannot be built', () => {
    const built = authenticationsOf([signIn()], context);
    expect(built.ok ? [] : built.error.map((problem) => problem.code)).toEqual([
      'error_extension_setup_invalid',
    ]);
  });

  it('serves nothing when the workspace did not load or has no database URL', async () => {
    expect(await startApi(undefined, {}, logger)).toEqual({ ok: true, value: undefined });
    expect(await startApi(workspace, {}, logger)).toEqual({ ok: true, value: undefined });
  });

  it('stops on the problems of the code configuration', async () => {
    const broken = {
      code: 'error_configuration_undefined',
      kind: 'invalid',
      message: 'm',
      fix: 'f',
    } as const;
    const environment = {
      EDGAR_DATABASE_URL: 'postgres://edgar:edgar@127.0.0.1:5432/edgar',
      EDGAR_APPLICATION_DATABASE_URL: 'postgres://edgar_application:app@127.0.0.1:5432/edgar',
    };
    const started = await startApi(workspace, environment, logger, undefined, async () =>
      err([broken]),
    );
    expect(started).toEqual({ ok: false, error: [broken] });
  });
});

describe('the access token sign-in', () => {
  const refusing: Authentication = async () =>
    err({ code: 'error_test_signature', kind: 'unauthenticated', message: 'bad', fix: 'x' });
  const token: Authentication = async (headers) =>
    headers.get('authorization') === 'Bearer t'
      ? ok({ subject: 's', email: 'one@example.com' })
      : err({ code: 'error_token_invalid', kind: 'unauthenticated', message: 'bad', fix: 'x' });
  const endpoints = endpointsOf(
    {
      access: {
        authentications: [refusing],
        members: async () => ok({ id: memberId.parse(member), roles }),
        refused: () => undefined,
      },
      handlers: { tokensList: async () => ok({ tokens: [], address: null }) },
      limits: {
        failures: createLimiter({ limit: 100, windowMs: 60_000 }),
        member: createLimiter({ limit: 100, windowMs: 60_000 }),
      },
      log: logger,
      maxBodyBytes: 4096,
    },
    token,
  );

  it('is taken on /mcp and refused on /v1, which keeps the extensions sign-in alone', async () => {
    const headers = { authorization: 'Bearer t', 'content-type': 'application/json' };
    const api = await endpoints.api(
      new Request('http://localhost/v1/tokens', { headers }),
      '127.0.0.1',
    );
    const mcp = await endpoints.mcp(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      '127.0.0.1',
    );
    expect([api.status, mcp.status, await mcp.json()]).toEqual([
      401,
      200,
      { jsonrpc: '2.0', id: 1, result: {} },
    ]);
  });

  it('answers /mcp without a token as before, with the extensions refusal', async () => {
    const mcp = await endpoints.mcp(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      '127.0.0.1',
    );
    expect(mcp.status).toBe(401);
  });
});

describe('failed token sign-ins on /mcp', () => {
  const proxy: Authentication = async (headers) =>
    headers.get('x-proxy-identity') === 'one'
      ? ok({ subject: 's', email: 'one@example.com' })
      : err({ code: 'error_test_signature', kind: 'unauthenticated', message: 'bad', fix: 'x' });
  const token: Authentication = async (headers) =>
    headers.get('authorization') === 'Bearer good'
      ? ok({ subject: 's', email: 'one@example.com' })
      : err({ code: 'error_token_invalid', kind: 'unauthenticated', message: 'bad', fix: 'x' });

  /**
   * Posts one ping to /mcp with an authorization header.
   * @param endpoints The endpoints.
   * @param authorization The header value.
   * @returns The response status.
   */
  async function ping(endpoints: ReturnType<typeof endpointsOf>, authorization: string) {
    const response = await endpoints.mcp(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      '127.0.0.1',
    );
    return response.status;
  }

  it('try only the token sign-in once an address is past its limit, never the extension sign-in', async () => {
    let proxied = 0;
    const counted: Authentication = async (headers) => {
      proxied += 1;
      return proxy(headers);
    };
    const endpoints = endpointsOf(
      {
        access: {
          authentications: [counted],
          members: async () => ok({ id: memberId.parse(member), roles }),
          refused: () => undefined,
        },
        handlers: {},
        limits: {
          failures: createLimiter({ limit: 1000, windowMs: 60_000 }),
          member: createLimiter({ limit: 1000, windowMs: 60_000 }),
        },
        log: logger,
        maxBodyBytes: 4096,
      },
      token,
    );
    for (let attempt = 0; attempt < 60; attempt += 1)
      await ping(endpoints, `Bearer junk${attempt}`);
    const before = proxied;
    const blocked = await ping(endpoints, 'Bearer junk-after');
    const valid = await ping(endpoints, 'Bearer good');
    expect({ blocked, valid, proxied: proxied - before }).toEqual({
      blocked: 429,
      valid: 200,
      proxied: 0,
    });
  });

  it('block neither a valid token on /mcp nor the proxy sign-in on /v1, though every caller shares one address', async () => {
    const endpoints = endpointsOf(
      {
        access: {
          authentications: [proxy],
          members: async () => ok({ id: memberId.parse(member), roles }),
          refused: () => undefined,
        },
        handlers: { tokensList: async () => ok({ tokens: [], address: null }) },
        limits: {
          failures: createLimiter({ limit: 60, windowMs: 60_000 }),
          member: createLimiter({ limit: 1000, windowMs: 60_000 }),
        },
        log: logger,
        maxBodyBytes: 4096,
      },
      token,
    );
    const bad = [];
    for (let attempt = 0; attempt < 70; attempt += 1)
      bad.push(await ping(endpoints, `Bearer edgar_pat_${attempt}`));
    const valid = await ping(endpoints, 'Bearer good');
    const api = await endpoints.api(
      new Request('http://localhost/v1/tokens', { headers: { 'x-proxy-identity': 'one' } }),
      '127.0.0.1',
    );
    expect({ first: bad[0], last: bad.at(-1), valid, api: api.status }).toEqual({
      first: 401,
      last: 429,
      valid: 200,
      api: 200,
    });
  });
});

describe('a token store that fails', () => {
  it('answers 503 on /mcp, not the 401 of the sign-in before it, and logs why', async () => {
    const database = unreachableDatabase();
    const logged: string[] = [];
    const log = {
      log: (_level: string, message: string) => {
        logged.push(message);
      },
    };
    const endpoints = endpointsOf(
      {
        access: {
          authentications: [
            async () =>
              err({
                code: 'error_test_signature',
                kind: 'unauthenticated',
                message: 'bad',
                fix: 'x',
              }),
          ],
          members: async () => ok({ id: memberId.parse(member), roles }),
          refused: () => undefined,
        },
        handlers: {},
        limits: {
          failures: createLimiter({ limit: 100, windowMs: 60_000 }),
          member: createLimiter({ limit: 100, windowMs: 60_000 }),
        },
        log: logger,
        maxBodyBytes: 4096,
      },
      createTokenAuthentication(createFindToken(database, log)),
    );
    try {
      const response = await endpoints.mcp(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            authorization: `Bearer edgar_pat_${'A'.repeat(43)}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
        }),
        '127.0.0.1',
      );
      expect({ status: response.status, logged }).toEqual({
        status: 503,
        logged: ['token_find_failed'],
      });
    } finally {
      await database.destroy();
    }
  });
});

describe('decisions over a token', () => {
  it('refuses questions_answer to a write token on /mcp, and still answers for the proxy sign-in on /v1', async () => {
    let answered = 0;
    const proxy: Authentication = async (headers) =>
      headers.get('x-proxy-identity') === 'one'
        ? ok({ subject: 's', email: 'one@example.com' })
        : err({ code: 'error_test_signature', kind: 'unauthenticated', message: 'bad', fix: 'x' });
    const token: Authentication = async (headers) =>
      headers.get('authorization') === 'Bearer good'
        ? ok({ subject: 's', email: 'one@example.com', readOnly: false, viaToken: true })
        : err({ code: 'error_token_invalid', kind: 'unauthenticated', message: 'bad', fix: 'x' });
    const endpoints = endpointsOf(
      {
        access: {
          authentications: [proxy],
          members: async () =>
            ok({ id: memberId.parse(member), roles: { workspace: 'admin', projects: new Map() } }),
          refused: () => undefined,
        },
        handlers: {
          questionsAnswer: async () => {
            answered += 1;
            return err({ code: 'error_question_gone', kind: 'not_found', message: 'm', fix: 'f' });
          },
        },
        limits: {
          failures: createLimiter({ limit: 100, windowMs: 60_000 }),
          member: createLimiter({ limit: 100, windowMs: 60_000 }),
        },
        log: logger,
        maxBodyBytes: 4096,
      },
      token,
    );
    const questionId = '0195f0a0-0000-7000-8000-0000000000aa';
    const mcp = await endpoints.mcp(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: { authorization: 'Bearer good', 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'questions_answer', arguments: { questionId, optionId: 'yes' } },
        }),
      }),
      '127.0.0.1',
    );
    const byToken = answered;
    await endpoints.api(
      new Request(`http://localhost/v1/questions/${questionId}/answers`, {
        method: 'POST',
        headers: { 'x-proxy-identity': 'one', 'content-type': 'application/json' },
        body: JSON.stringify({ optionId: 'yes' }),
      }),
      '127.0.0.1',
    );
    const replied = z
      .object({
        result: z.object({
          isError: z.boolean(),
          content: z.tuple([z.object({ text: z.string() })]),
        }),
      })
      .parse(await mcp.json());
    expect({
      isError: replied.result.isError,
      body: z.json().parse(JSON.parse(replied.result.content[0].text)),
      byToken,
      byProxy: answered,
    }).toEqual({
      isError: true,
      body: {
        ok: false,
        error: {
          code: 'not_permitted',
          message:
            'A personal access token cannot take question.answer: a decision must come from the person, signed in to EDGAR.',
          fix: 'Answer or approve in the web console or in chat, signed in as yourself.',
        },
      },
      byToken: 0,
      byProxy: 1,
    });
  });
});
