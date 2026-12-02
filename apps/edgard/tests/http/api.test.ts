import { WorkspaceFile } from '@edgar/configuration';
import { defineExtension, err, memberId, ok, type Authentication } from '@edgar/core';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { authenticationsOf, endpointsOf, startApi } from '../../src/http/api';
import { createLimiter } from '../../src/http/rate';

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
