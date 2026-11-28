import { WorkspaceFile } from '@edgar/configuration';
import { defineExtension, err, ok, type Authentication } from '@edgar/core';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { authenticationsOf, startApi } from '../../src/http/api';

const logger = { log: () => undefined };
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
