import { WorkspaceFile } from '@edgar/configuration';
import { defineExtension, err, ok, problem } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { openai } from '@edgar/extension-openai';
import { defineRuntime, errors } from '@edgar/runtime';
import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { z } from 'zod';
import { startApi } from '../../src/http/api';
import { seedProject } from '../handlers/seed';

const fresh = await freshDatabase();
await seedProject(fresh.database, 'alpha');
afterAll(fresh.drop);

const workspace = {
  root: '/nowhere',
  file: WorkspaceFile.parse({ workspace: { name: 'demo' } }),
  projects: [],
};
const environment = {
  EDGAR_DATABASE_URL: 'postgres://owner:owner@127.0.0.1:5432/edgar',
  EDGAR_APPLICATION_DATABASE_URL: fresh.applicationURL,
  OPENAI_API_KEY: 'not-a-key',
};

const mounted = defineExtension({
  name: 'one-runtime',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  runtime: defineRuntime({
    name: 'codex',
    capabilities: { resume: true, preToolHook: true, osSandboxOnly: false },
    providers: [openai],
    create: () => err(problem(errors, 'error_runtime_not_defined')),
  }),
});

describe('a memory search', () => {
  test('sends no text outside EDGAR, though a mounted model provider has its key', async () => {
    const started = await startApi(
      workspace,
      environment,
      { log: () => undefined },
      undefined,
      async () => ok([mounted()]),
    );
    const codes = started.ok ? [] : started.error.map((found) => found.code);
    if (!started.ok || started.value === undefined) throw new Error(`not started: ${codes.join()}`);
    const api = started.value;
    const sent = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('refused'));
    const request = new Request('http://localhost/v1/memories?q=green+build');
    const answer = await api.local.api(request, '127.0.0.1');
    const calls = sent.mock.calls.length;
    sent.mockRestore();
    await api.stop();
    expect([answer.status, calls]).toEqual([200, 0]);
  });
});
