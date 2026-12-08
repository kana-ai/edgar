import { afterAll, describe, expect, test } from 'bun:test';
import { ProjectFile } from '@edgar/configuration';
import {
  err,
  ok,
  runId as runIdSchema,
  type EnvironmentLease,
  type EnvironmentRequest,
  type ProviderError,
  type Result,
  type SlotEnvironment,
} from '@edgar/core';
import type { GitPort, HostFacts } from '@edgar/runtime';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baselineOf, checksOf, type ChecksContext } from '../../src/cards/checks';
import { releaseBefore, runEnvironments } from '../../src/cards/environments';
import { prepareOf, setupOf } from '../../src/cards/setup';

const root = await mkdtemp(join(tmpdir(), 'edgar-environments-'));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const run = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000a1');
const other = runIdSchema.parse('0195f0a0-0000-7000-8000-0000000000a2');
const slot = { path: join(root, 'slots', run), base: 'b'.repeat(40) };
const signal = new AbortController().signal;
const everything: HostFacts = {
  systemd: 999,
  controllers: new Set(['cgroup2', 'memory', 'pids']),
  agentUser: true,
  workerUnit: 'edgar-work.service',
};
const down: ProviderError = {
  code: 'error_stack_unhealthy',
  kind: 'unavailable',
  message: 'The stack did not answer its health check.',
  fix: 'Repair the stack.',
  retry: 'temporary',
  progress: 'sent_without_answer',
  provider: 'acme-stack',
  operation: 'acquire',
  vendorCode: undefined,
  target: undefined,
  cause: undefined,
};

/**
 * Builds a provider that logs what it was asked and hands out the given answers in turn.
 * @param log Where each acquire and release is written, in order.
 * @param answers What each acquire answers: variables, or "down" for a failure; the last one repeats.
 * @returns The provider.
 */
function providerOf(
  log: string[],
  answers: readonly (Readonly<Record<string, string>> | 'down')[],
): SlotEnvironment {
  let asked = 0;
  return {
    acquire: async (
      request: EnvironmentRequest,
    ): Promise<Result<EnvironmentLease, ProviderError>> => {
      log.push(`acquire ${request.project} ${request.runId} ${request.checkout}`);
      const answer = answers[Math.min(asked, answers.length - 1)] ?? 'down';
      asked += 1;
      if (answer === 'down') return err(down);
      const release = async (): Promise<Result<void, ProviderError>> => {
        log.push(`release ${request.runId}`);
        return ok(undefined);
      };
      return ok({ variables: answer, release });
    },
  };
}

const quiet = { log: () => undefined };
const stackUrl = { API_URL: 'http://127.0.0.1:3001' };

/** A git port for setup steps that never write the checkout, so it is never read. */
const unusedGit: GitPort = {
  run: async () => {
    throw new Error('no setup step here reads git');
  },
  exists: async () => false,
  remove: async () => undefined,
  folder: async () => {
    throw new Error('no setup step here reads git');
  },
  lock: (_path, work) => work(),
};

describe('runEnvironments', () => {
  test("acquires a run's environment once, however many ask, and gives a project with no provider none", async () => {
    const log: string[] = [];
    const environments = runEnvironments(new Map([['web', providerOf(log, [stackUrl])]]), quiet);
    const request = { project: 'web', runId: run, checkout: slot.path, signal };
    const [first, second] = await Promise.all([
      environments.acquire(request),
      environments.acquire(request),
    ]);
    expect(first).toEqual(ok(stackUrl));
    expect(second).toEqual(ok(stackUrl));
    expect(environments.known(run)).toEqual(stackUrl);
    expect(await environments.acquire({ ...request, project: 'api' })).toEqual(ok({}));
    expect(environments.known(other)).toEqual({});
    expect(log).toEqual([`acquire web ${run} ${slot.path}`]);
  });

  test('answers a failed acquire with error_slot_environment_failed and asks again next time', async () => {
    const log: string[] = [];
    const lines: string[] = [];
    const logger = {
      log: (_level: string, message: string) => {
        lines.push(message);
      },
    };
    const provider = providerOf(log, ['down', stackUrl]);
    const environments = runEnvironments(new Map([['web', provider]]), logger);
    const request = { project: 'web', runId: run, checkout: slot.path, signal };
    const failed = await environments.acquire(request);
    expect(failed.ok ? undefined : failed.error.code).toBe('error_slot_environment_failed');
    expect(environments.known(run)).toEqual({});
    expect(await environments.acquire(request)).toEqual(ok(stackUrl));
    expect(log).toHaveLength(2);
    expect(lines).toEqual(['slot environment failed']);
  });

  test('answers an acquire the provider refused before starting anything, as when every stack slot is leased, with error_slot_environment_busy and logs why', async () => {
    const lines: string[] = [];
    const logger = {
      log: (_level: string, message: string, fields?: Readonly<Record<string, unknown>>) => {
        lines.push(`${message} ${String(fields?.['reason'])}`);
      },
    };
    const full: ProviderError = {
      ...down,
      code: 'error_stack_pool_full',
      message: 'Every one of the 1 stack slots of project web is leased to another run.',
      progress: 'not_sent',
    };
    const provider: SlotEnvironment = { acquire: async () => err(full) };
    const environments = runEnvironments(new Map([['web', provider]]), logger);
    const found = await environments.acquire({
      project: 'web',
      runId: run,
      checkout: slot.path,
      signal,
    });
    expect(found.ok ? undefined : found.error.code).toBe('error_slot_environment_busy');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`error_stack_pool_full: ${full.message}`);
  });

  test('refuses variables a unit could not take, and gives that lease back at once', async () => {
    const log: string[] = [];
    const bad = [{ 'api-url': 'x' }, { API_URL: 'one\ntwo' }];
    for (const variables of bad) {
      const environments = runEnvironments(new Map([['web', providerOf(log, [variables])]]), quiet);
      const found = await environments.acquire({
        project: 'web',
        runId: run,
        checkout: slot.path,
        signal,
      });
      expect(found.ok ? undefined : found.error.code).toBe('error_slot_environment_failed');
    }
    expect(log.filter((line) => line.startsWith('release'))).toHaveLength(2);
  });

  test("releases a run's lease once, and a run with none releases nothing", async () => {
    const log: string[] = [];
    const environments = runEnvironments(new Map([['web', providerOf(log, [stackUrl])]]), quiet);
    const pending = environments.acquire({
      project: 'web',
      runId: run,
      checkout: slot.path,
      signal,
    });
    await environments.release(run);
    await environments.release(run);
    await environments.release(other);
    expect(await pending).toEqual(ok(stackUrl));
    expect(environments.known(run)).toEqual({});
    expect(log).toEqual([`acquire web ${run} ${slot.path}`, `release ${run}`]);
  });

  test('acquires an environment again when asked for a fresh one, and keeps the lease it held when that fails', async () => {
    const log: string[] = [];
    const later = { API_URL: 'http://127.0.0.1:3002' };
    const provider = providerOf(log, [stackUrl, later, 'down']);
    const environments = runEnvironments(new Map([['web', provider]]), quiet);
    const request = { project: 'web', runId: run, checkout: slot.path, signal };
    expect(await environments.fresh(request)).toEqual(ok(stackUrl));
    expect(await environments.fresh(request)).toEqual(ok(later));
    expect(environments.known(run)).toEqual(later);
    const failed = await environments.fresh(request);
    expect(failed.ok ? undefined : failed.error.code).toBe('error_slot_environment_failed');
    await environments.release(run);
    const asked = `acquire web ${run} ${slot.path}`;
    expect(log).toEqual([asked, asked, asked, `release ${run}`]);
    expect(await environments.fresh({ ...request, project: 'api' })).toEqual(ok({}));
  });

  test('gives back the lease of a run that waits long, and acquires again before its next session, once', async () => {
    const log: string[] = [];
    const later = { API_URL: 'http://127.0.0.1:3002' };
    const environments = runEnvironments(
      new Map([['web', providerOf(log, [stackUrl, later])]]),
      quiet,
    );
    const request = { project: 'web', runId: run, checkout: slot.path, signal };
    await environments.acquire(request);
    await environments.idle(run);
    expect(environments.known(run)).toEqual({});
    expect(await environments.resume(request)).toEqual(ok(later));
    expect(await environments.resume(request)).toEqual(ok(later));
    const asked = `acquire web ${run} ${slot.path}`;
    expect(log).toEqual([asked, `release ${run}`, asked]);
  });

  test('a run that never gave its lease back resumes with what it holds, and one released for good or acquired fresh since acquires nothing more', async () => {
    const log: string[] = [];
    const environments = runEnvironments(new Map([['web', providerOf(log, [stackUrl])]]), quiet);
    const request = { project: 'web', runId: run, checkout: slot.path, signal };
    expect(await environments.resume(request)).toEqual(ok({}));
    await environments.acquire(request);
    expect(await environments.resume(request)).toEqual(ok(stackUrl));
    await environments.idle(run);
    await environments.release(run);
    expect(await environments.resume(request)).toEqual(ok({}));
    await environments.idle(other);
    await environments.fresh({ ...request, runId: other });
    expect(await environments.resume({ ...request, runId: other })).toEqual(ok(stackUrl));
    const asked = `acquire web ${run} ${slot.path}`;
    expect(log).toEqual([asked, `release ${run}`, `acquire web ${other} ${slot.path}`]);
  });

  test("gives back a run's environment before its slot is removed", async () => {
    const log: string[] = [];
    const environments = runEnvironments(new Map([['web', providerOf(log, [stackUrl])]]), quiet);
    await environments.acquire({ project: 'web', runId: run, checkout: slot.path, signal });
    const remove = releaseBefore(environments, async (id) => {
      log.push(`remove ${id}`);
    });
    await remove(run);
    await remove(run);
    expect(log.slice(1)).toEqual([`release ${run}`, `remove ${run}`, `remove ${run}`]);
  });
});

/**
 * Builds a checks context over fake effects whose every launch is logged with the environment file it was given.
 * @param environments The runs' slot environments.
 * @param log Where each launch is written, in order.
 * @returns The context.
 */
function checksContext(
  environments: ReturnType<typeof runEnvironments>,
  log: string[],
): ChecksContext {
  let written = '';
  return {
    sessionRoot: '/srv/sessions',
    searchPath: '/usr/bin:/bin',
    registryProxyUrl: 'http://127.0.0.1:7002',
    projectCaches: join(root, 'caches'),
    effects: {
      write: (_path, text) => {
        written = text;
        return ok(undefined);
      },
      run: async () => 0,
      capture: async (argv) => {
        log.push(
          `${argv.at(-1) ?? ''} ${written.includes('API_URL="http://127.0.0.1:3001"') ? 'with' : 'without'} the stack`,
        );
        return { code: 0, output: '' };
      },
    },
    secrets: [],
    facts: async () => everything,
    checkout: {
      slots: {
        create: async (id) => {
          const path = join(root, 'copies', id);
          await mkdir(path, { recursive: true });
          return ok({ runId: id, path });
        },
        check: async () => err(down),
        remove: async () => undefined,
        fetchMirror: async () => ok(''),
      },
      git: {
        run: async () => ok(''),
        exists: async () => false,
        remove: async () => undefined,
        folder: async () => ok(undefined),
        lock: (_path, work) => work(),
      },
      repositoryOf: async () =>
        ok({
          repository: { name: 'octo/web', url: 'https://github.com/octo/web.git' },
          project: 'web',
        }),
      runsRoot: join(root, 'runs'),
    },
    logger: quiet,
    environments,
  };
}

describe('a run with a slot environment', () => {
  const web = {
    folder: '/w/projects/web',
    file: ProjectFile.parse({
      project: { name: 'web' },
      repositories: [{ url: 'https://github.com/octo/web.git' }],
      setup: [{ name: 'deps', run: 'make deps' }],
      slot_environment: { mount: 'acme-stack' },
    }),
  };

  test('acquires after setup and before the checks, gives the checks its variables, and releases once', async () => {
    await mkdir(slot.path, { recursive: true });
    const log: string[] = [];
    const environments = runEnvironments(new Map([['web', providerOf(log, [stackUrl])]]), quiet);
    const context = checksContext(environments, log);
    const prepare = prepareOf(
      async () => undefined,
      setupOf(context, [web], unusedGit),
      environments,
    );
    expect(await prepare(slot.path, 'web', signal, run)).toEqual(ok(undefined));
    const check = checksOf(context)(slot);
    expect(await check({ name: 'unit', run: 'bun test' }, signal)).toMatchObject({ ok: true });
    expect(await check({ name: 'live', run: 'bun run live' }, signal)).toMatchObject({ ok: true });
    const remove = releaseBefore(environments, async () => undefined);
    await remove(run);
    await remove(run);
    expect(log).toEqual([
      'make deps without the stack',
      `acquire web ${run} ${slot.path}`,
      `acquire web ${run} ${slot.path}`,
      'bun test with the stack',
      'bun run live with the stack',
      `release ${run}`,
    ]);
  });

  test('acquires the environment again before the checks of each verify, once, so they run against the change', async () => {
    await mkdir(slot.path, { recursive: true });
    const log: string[] = [];
    const environments = runEnvironments(new Map([['web', providerOf(log, [stackUrl])]]), quiet);
    await environments.acquire({ project: 'web', runId: run, checkout: slot.path, signal });
    const verify = checksOf(checksContext(environments, log));
    for (const check of [verify(slot), verify(slot)]) {
      await check({ name: 'unit', run: 'bun test' }, signal);
      await check({ name: 'live', run: 'bun run live' }, signal);
    }
    const verified = [
      `acquire web ${run} ${slot.path}`,
      'bun test with the stack',
      'bun run live with the stack',
    ];
    expect(log.slice(1)).toEqual([...verified, ...verified]);
  });

  test('fails every check of the verify with error_slot_environment_failed, and launches none, when the run gets no environment', async () => {
    await mkdir(slot.path, { recursive: true });
    const log: string[] = [];
    const environments = runEnvironments(new Map([['web', providerOf(log, ['down'])]]), quiet);
    const check = checksOf(checksContext(environments, log))(slot);
    const first = await check({ name: 'unit', run: 'bun test' }, signal);
    const second = await check({ name: 'live', run: 'bun run live' }, signal);
    expect(first.ok ? undefined : first.error.code).toBe('error_slot_environment_failed');
    expect(second.ok ? undefined : second.error.code).toBe('error_slot_environment_failed');
    expect(log).toEqual([`acquire web ${run} ${slot.path}`]);
  });

  test("runs a check on a copy of the base with the run's own environment, and none when the run gets none", async () => {
    await mkdir(slot.path, { recursive: true });
    const log: string[] = [];
    const up = runEnvironments(new Map([['web', providerOf(log, [stackUrl])]]), quiet);
    const copied = await baselineOf(checksContext(up, log))(slot)(
      { name: 'unit', run: 'bun test' },
      signal,
    );
    expect(copied).toMatchObject({ ok: true });
    const failing = runEnvironments(new Map([['web', providerOf(log, ['down'])]]), quiet);
    const refused = await baselineOf(checksContext(failing, log))(slot)(
      { name: 'unit', run: 'bun test' },
      signal,
    );
    expect(refused.ok ? undefined : refused.error.code).toBe('error_slot_environment_failed');
    expect(log).toEqual([
      `acquire web ${run} ${slot.path}`,
      'bun test with the stack',
      `acquire web ${run} ${slot.path}`,
    ]);
  });

  test("acquires nothing for a checkout that is not a run's own, such as a base copy", async () => {
    const log: string[] = [];
    const environments = runEnvironments(new Map([['web', providerOf(log, [stackUrl])]]), quiet);
    const prepare = prepareOf(
      async () => undefined,
      async () => ok(undefined),
      environments,
    );
    expect(await prepare(slot.path, 'web', signal)).toEqual(ok(undefined));
    expect(log).toEqual([]);
  });
});
