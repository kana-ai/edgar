import { Secret, type LogFields, type Logger } from '@edgar/core';
import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { checks, log, maximumCheckPages, rerun } from '../../src/forge/checks';
import { answer, fixture, replay } from '../fixtures/replay';

const token = 'ghp_forge_token_never_logged';

const signal = new AbortController().signal;

/**
 * Builds a forge context over a fake fetcher.
 * @param answers The fetcher's answers, in order.
 * @returns The context and what the fetcher received.
 */
function contextWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  return {
    context: { environment: { GITHUB_TOKEN: new Secret(token) }, fetch: fake.fetch },
    sent: fake.sent,
  };
}

/** One line the forge logged. */
interface Line {
  readonly message: string;
  readonly fields: LogFields | undefined;
}

/**
 * Builds a log that keeps every line, at any level.
 * @param lines Where the lines go.
 * @returns The log.
 */
function logInto(lines: Line[]): Logger {
  const keep = (message: string, fields?: LogFields) => {
    lines.push({ message, fields });
  };
  return { info: keep, warn: keep, error: keep };
}

/**
 * Builds a forge context with a GitHub App credential over a fake fetcher, and a log that keeps its lines.
 * @param answers The fetcher's answers, in order, the installation token first.
 * @returns The context, what the fetcher received and the logged lines.
 */
function appContext(answers: readonly (Response | Error)[]) {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const fake = replay(answers);
  const lines: Line[] = [];
  const environment = {
    GITHUB_APP_ID: '123456',
    GITHUB_APP_INSTALLATION_ID: '42',
    GITHUB_APP_PRIVATE_KEY: new Secret(privateKey),
  };
  return {
    context: { environment, fetch: fake.fetch, log: logInto(lines) },
    sent: fake.sent,
    lines,
  };
}

const sha = '7638417db6d59f3c431d3e1f261cc637155684cd';

/**
 * Builds a check-runs page holding one run.
 * @param status The run's status.
 * @param conclusion The run's conclusion.
 * @returns The answer.
 */
function single(status: string, conclusion: string | null): Response {
  return answer(200, {
    total_count: 1,
    check_runs: [{ id: 7, name: 'build', status, conclusion }],
  });
}

describe('checks', () => {
  test('reads the captured check runs of a commit', async () => {
    const { context, sent } = contextWith([await fixture('forge/checks/page')]);
    expect(await checks(context, 'octo/example', sha, signal)).toEqual({
      ok: true,
      value: [
        { id: '4001', name: 'build', verdict: 'passed' },
        { id: '4002', name: 'test', verdict: 'pending' },
        { id: '4003', name: 'lint', verdict: 'failed' },
      ],
    });
    const url = new URL(sent[0]?.url ?? '');
    expect(url.pathname).toBe(`/repos/octo/example/commits/${sha}/check-runs`);
    expect([url.searchParams.get('per_page'), url.searchParams.get('page')]).toEqual(['100', '1']);
  });

  test.each([
    ['queued', null, 'pending'],
    ['in_progress', null, 'pending'],
    ['waiting', null, 'pending'],
    ['requested', null, 'pending'],
    ['pending', null, 'pending'],
    ['completed', 'success', 'passed'],
    ['completed', 'neutral', 'skipped'],
    ['completed', 'skipped', 'skipped'],
    ['completed', 'failure', 'failed'],
    ['completed', 'timed_out', 'failed'],
    ['completed', 'cancelled', 'failed'],
    ['completed', 'action_required', 'failed'],
    ['completed', 'startup_failure', 'failed'],
    ['completed', 'stale', 'failed'],
    ['completed', null, 'unavailable'],
    ['completed', 'something_new', 'unavailable'],
    ['something_new', null, 'unavailable'],
  ] as const)('reads status %s with conclusion %p as %s', async (status, conclusion, verdict) => {
    const { context } = contextWith([single(status, conclusion)]);
    expect(await checks(context, 'octo/example', sha, signal)).toMatchObject({
      ok: true,
      value: [{ verdict }],
    });
  });

  test('keeps only the newest run of a check, so a cancelled run a newer one replaced does not fail the commit', async () => {
    const { context } = contextWith([
      answer(200, {
        total_count: 3,
        check_runs: [
          { id: 9, name: 'package_versions', status: 'completed', conclusion: 'success' },
          { id: 8, name: 'build', status: 'completed', conclusion: 'success' },
          { id: 7, name: 'package_versions', status: 'completed', conclusion: 'cancelled' },
        ],
      }),
    ]);
    expect(await checks(context, 'octo/example', sha, signal)).toEqual({
      ok: true,
      value: [
        { id: '9', name: 'package_versions', verdict: 'passed' },
        { id: '8', name: 'build', verdict: 'passed' },
      ],
    });
  });

  test('a newer failing run of a check outweighs an older passing one', async () => {
    const { context } = contextWith([
      answer(200, {
        total_count: 2,
        check_runs: [
          { id: 5, name: 'test', status: 'completed', conclusion: 'success' },
          { id: 6, name: 'test', status: 'completed', conclusion: 'failure' },
        ],
      }),
    ]);
    expect(await checks(context, 'octo/example', sha, signal)).toEqual({
      ok: true,
      value: [{ id: '6', name: 'test', verdict: 'failed' }],
    });
  });

  test('reads every page until the total is reached', async () => {
    const run = (id: number) => ({
      id,
      name: `check ${id}`,
      status: 'completed',
      conclusion: 'success',
    });
    const full = Array.from({ length: 100 }, (_, index) => run(index + 1));
    const { context, sent } = contextWith([
      answer(200, { total_count: 101, check_runs: full }),
      answer(200, { total_count: 101, check_runs: [run(101)] }),
    ]);
    const result = await checks(context, 'octo/example', sha, signal);
    expect(result.ok ? result.value.length : 0).toBe(101);
    expect(sent.map((each) => new URL(each.url).searchParams.get('page'))).toEqual(['1', '2']);
  });

  test('gives up past the page cap rather than report a partial list', async () => {
    const full = Array.from({ length: 100 }, (_, index) => ({
      id: index + 1,
      name: 'x',
      status: 'completed',
      conclusion: 'success',
    }));
    const pages = Array.from({ length: maximumCheckPages }, () =>
      answer(200, { total_count: 5000, check_runs: full }),
    );
    const { context, sent } = contextWith(pages);
    expect(await checks(context, 'octo/example', sha, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_checks_incomplete' },
    });
    expect(sent).toHaveLength(maximumCheckPages);
  });

  test('refuses a commit that is not 40 hex digits without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await checks(context, 'octo/example', 'main', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toHaveLength(0);
  });
});

describe('rerun', () => {
  test('reruns the job of a check GitHub Actions runs, which the Checks API refuses to rerequest', async () => {
    const { context, sent } = contextWith([
      await fixture('forge/checks/run'),
      await fixture('forge/checks/rerequested'),
    ]);
    expect(await rerun(context, 'octo/example', '4003', signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(sent.map((entry) => [entry.init.method, new URL(entry.url).pathname])).toEqual([
      ['GET', '/repos/octo/example/check-runs/4003'],
      ['POST', '/repos/octo/example/actions/jobs/4003/rerun'],
    ]);
  });

  test('rerequests a check another app runs', async () => {
    const { context, sent } = contextWith([
      answer(200, { id: 4004, app: { id: 9, slug: 'example-ci' } }),
      await fixture('forge/checks/rerequested'),
    ]);
    expect(await rerun(context, 'octo/example', '4004', signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(sent.map((entry) => [entry.init.method, new URL(entry.url).pathname])).toEqual([
      ['GET', '/repos/octo/example/check-runs/4004'],
      ['POST', '/repos/octo/example/check-runs/4004/rerequest'],
    ]);
  });

  test('keeps a refused rerun as the denied failure it is', async () => {
    const { context } = contextWith([
      answer(200, { id: 4004, app: { id: 9, slug: 'example-ci' } }),
      answer(403, { message: 'Resource not accessible by integration' }),
    ]);
    expect(await rerun(context, 'octo/example', '4004', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_denied', kind: 'denied', operation: 'checks.rerequest' },
    });
  });

  test('names the refused operation in the fix, so a person grants the permission it needs', async () => {
    const { context } = contextWith([
      answer(200, { id: 4004, app: { id: 9, slug: 'example-ci' } }),
      answer(403, { message: 'Resource not accessible by integration' }),
    ]);
    const refused = await rerun(context, 'octo/example', '4004', signal);
    expect(refused.ok ? '' : refused.error.fix).toContain('checks.rerequest');
  });

  test('refuses a rerun the App was granted no write for, with no call beyond its token, and logs its grants', async () => {
    const app = appContext([
      answer(201, {
        token: 'ghs_read_only',
        expires_at: '2099-01-01T00:00:00Z',
        permissions: { actions: 'read', checks: 'read', contents: 'write' },
      }),
    ]);
    expect(await rerun(app.context, 'octo/example', '4003', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_rerun_not_permitted', kind: 'denied', progress: 'not_sent' },
    });
    expect(app.sent.map((entry) => new URL(entry.url).pathname)).toEqual([
      '/app/installations/42/access_tokens',
    ]);
    expect(app.lines).toEqual([
      {
        message: 'github rerun',
        fields: {
          repository: 'octo/example',
          check: '4003',
          path: 'refused',
          actions: 'read',
          checks: 'read',
          code: 'error_github_rerun_not_permitted',
        },
      },
    ]);
  });

  test("logs the path a rerun took and the installation's grants", async () => {
    const app = appContext([
      answer(201, {
        token: 'ghs_actions_write',
        expires_at: '2099-01-01T00:00:00Z',
        permissions: { actions: 'write', contents: 'write' },
      }),
      await fixture('forge/checks/run'),
      await fixture('forge/checks/rerequested'),
    ]);
    expect(await rerun(app.context, 'octo/example', '4003', signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(app.lines).toEqual([
      {
        message: 'github rerun',
        fields: {
          repository: 'octo/example',
          check: '4003',
          path: 'actions.rerun_job',
          actions: 'write',
          checks: 'none',
          code: null,
        },
      },
    ]);
  });

  test('logs a token, whose grants GitHub does not list, as token', async () => {
    const { context } = contextWith([
      answer(200, { id: 4004, app: { id: 9, slug: 'example-ci' } }),
      answer(403, { message: 'Resource not accessible by integration' }),
    ]);
    const lines: Line[] = [];
    await rerun({ ...context, log: logInto(lines) }, 'octo/example', '4004', signal);
    expect(lines).toEqual([
      {
        message: 'github rerun',
        fields: {
          repository: 'octo/example',
          check: '4004',
          path: 'checks.rerequest',
          actions: 'token',
          checks: 'token',
          code: 'error_github_denied',
        },
      },
    ]);
  });

  test('refuses a check id that is not a number without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await rerun(context, 'octo/example', '../x', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toHaveLength(0);
  });
});

describe('log', () => {
  test("reads the captured check run's own title, summary and text", async () => {
    const { context, sent } = contextWith([await fixture('forge/checks/run')]);
    expect(await log(context, 'octo/example', '4003', signal)).toEqual({
      ok: true,
      value:
        '2 problems\n\noxlint found 2 problems.\n\nsrc/a.ts:1:7 no-unused-vars\nsrc/b.ts:4:3 no-empty',
    });
    expect(sent[0]?.init.method).toBe('GET');
    expect(new URL(sent[0]?.url ?? '').pathname).toBe('/repos/octo/example/check-runs/4003');
  });

  test('reads a check run that reported nothing as empty text', async () => {
    const quiet = { id: 4001, output: { title: null, summary: null, text: null } };
    const { context } = contextWith([answer(200, quiet)]);
    expect(await log(context, 'octo/example', '4001', signal)).toEqual({ ok: true, value: '' });
  });

  test('refuses a check id that is not a number without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await log(context, 'octo/example', '../x', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toHaveLength(0);
  });
});
