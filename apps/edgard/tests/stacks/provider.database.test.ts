import { afterAll, describe, expect, test } from 'bun:test';
import { ProjectFile, type Project } from '@edgar/configuration';
import { ok, runId, type EvidenceRequest, type RunId, type SlotEnvironment } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import type { HostFacts } from '@edgar/runtime';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checksOf, type ChecksContext } from '../../src/cards/checks';
import { releaseBefore, runEnvironments } from '../../src/cards/environments';
import type { Logger } from '../../src/process/logger';
import { stackHelper } from '@edgar/runtime';
import { heldLease } from '../../src/stacks/leases';
import { stackEnvironments, type HostRoom, type Stacks } from '../../src/stacks/provider';
import { screenshotMount } from '../../src/stacks/screenshots';
import { seedProject, seedRun } from '../handlers/seed';

const fresh = await freshDatabase();
const root = await mkdtemp(join(tmpdir(), 'edgar-stacks-'));

afterAll(async () => {
  await fresh.drop();
  await rm(root, { recursive: true, force: true });
});

const projectId = await seedProject(fresh.database, 'web');
const signal = new AbortController().signal;
const quiet = { log: () => undefined };

/** One line a logger was given. */
interface Line {
  readonly level: string;
  readonly message: string;
  readonly fields: Readonly<Record<string, unknown>> | undefined;
}

/** A logger that keeps each line it is given. */
interface Listening extends Logger {
  readonly lines: Line[];
}

/**
 * Builds a logger that keeps each line it is given.
 * @returns The logger.
 */
function listening(): Listening {
  const lines: Line[] = [];
  return {
    lines,
    log: (level, message, fields) => {
      lines.push({ level, message, fields });
    },
  };
}
const plenty: HostRoom = { diskBytes: 500 * 1024 ** 3, memoryBytes: 64 * 1024 ** 3 };
const everything: HostFacts = {
  systemd: 999,
  controllers: new Set(['cgroup2', 'memory', 'pids']),
  agentUser: true,
  workerUnit: 'edgar-work.service',
};

/**
 * Seeds a run of the project, by default one the team started.
 * @param input The run's input, which names its trust.
 * @returns The run's id.
 */
async function newRun(input: Readonly<Record<string, string>> = { trust: 'team' }): Promise<RunId> {
  return runId.parse(await seedRun(fresh.database, projectId, { input }));
}

/**
 * Builds a project with a `[stack]`.
 * @param name The project's name.
 * @param stack The raw `[stack]` table.
 * @returns The loaded project.
 */
function stacked(name: string, stack: object): Project {
  const file = ProjectFile.parse({
    project: { name },
    repositories: [{ url: `https://example.com/acme/${name}` }],
    stack,
  });
  return { folder: `/w/projects/${name}`, file };
}

/** What the fake host saw: each helper call as its verb, project and slot, each check as its command and the API_URL its unit got, and what each helper verb read on stdin. */
interface Host {
  readonly log: string[];
  readonly inputs: Map<string, string>;
  readonly effects: ChecksContext['effects'];
}

/**
 * Builds a host whose helper answers each verb from a list, in turn, the last answer repeating, and logs every call.
 * @param answers The exit codes of each verb; a verb not listed exits 0.
 * @returns The host.
 */
function hostOf(answers: Readonly<Partial<Record<string, readonly number[]>>> = {}): Host {
  const log: string[] = [];
  const inputs = new Map<string, string>();
  const asked = new Map<string, number>();
  let unitFile = '';
  const effects: ChecksContext['effects'] = {
    write: (_path, text) => {
      unitFile = text;
      return ok(undefined);
    },
    run: async () => 0,
    capture: async (argv, input) => {
      if (argv[4] !== stackHelper) {
        const url = /^API_URL="([^"]*)"$/m.exec(unitFile)?.[1] ?? 'none';
        log.push(`check ${argv.at(-1) ?? ''} API_URL=${url}`);
        return { code: 0, output: '' };
      }
      const [verb = '', project = '', slot = ''] = argv.slice(5);
      inputs.set(verb, input ?? '');
      const count = asked.get(verb) ?? 0;
      asked.set(verb, count + 1);
      const codes = answers[verb] ?? [0];
      log.push(`${verb} ${project} ${slot}`);
      return { code: codes[Math.min(count, codes.length - 1)] ?? 0, output: `${verb} said no\n` };
    },
  };
  return { log, inputs, effects };
}

/**
 * Builds the stacks of the given projects over a fake host.
 * @param projects The projects.
 * @param host The fake host.
 * @param room The host's free room.
 * @param logger Where the stacks log.
 * @returns The stacks.
 */
function stacksOf(
  projects: readonly Project[],
  host: Host,
  room: HostRoom = plenty,
  logger: Logger = quiet,
): Stacks {
  const built = stackEnvironments(projects, {
    database: fresh.database,
    effects: host.effects,
    room: async () => room,
    pauseMilliseconds: 10,
    callMilliseconds: 60_000,
    logger,
  });
  if (!built.ok) throw new Error('the stacks must build');
  return built.value;
}

/**
 * Gets the slot environment of a project.
 * @param stacks The stacks.
 * @param project The project.
 * @returns Its provider.
 */
function providerOf(stacks: Stacks, project: string): SlotEnvironment {
  const provider = stacks.providers.get(project);
  if (provider === undefined) throw new Error(`no stack for ${project}`);
  return provider;
}

/**
 * Builds a project with a pool of two stack slots that needs 20 GB of disk and 4 GB of memory, so each test leases from a pool of its own.
 * @param name The project's name.
 * @returns The loaded project.
 */
function webLike(name: string): Project {
  return stacked(name, {
    pool: 2,
    environment: { API_URL: 'http://127.0.0.1:{port:3000}', STACK: 'acme-{slot}' },
    needs: { disk_gb: 20, memory_gb: 4 },
  });
}

describe('a stack slot environment', () => {
  test("leases a slot, runs up, waits until healthy, and hands back that slot's variables", async () => {
    const run = await newRun();
    const host = hostOf({ health: [75, 75, 0] });
    const lease = await providerOf(stacksOf([webLike('shop')], host), 'shop').acquire({
      project: 'shop',
      runId: run,
      checkout: `/srv/slots/${run}`,
      signal,
    });
    expect(lease.ok && lease.value.variables).toEqual({
      API_URL: 'http://127.0.0.1:3000',
      STACK: 'acme-1',
    });
    expect(host.log).toEqual(['up shop 1', 'health shop 1', 'health shop 1', 'health shop 1']);
    expect(host.inputs.get('up')).toBe("API_URL='http://127.0.0.1:3000'\nSTACK='acme-1'\n");
    expect(await heldLease(fresh.database, run)).toEqual(ok({ project: 'shop', slot: 1 }));
    if (lease.ok) expect(await lease.value.release()).toEqual(ok(undefined));
    expect(host.log.at(-1)).toBe('down shop 1');
    expect(await heldLease(fresh.database, run)).toEqual(ok(undefined));
  });

  test("gives a [stack] project's checks the variables of the run's own slot, and takes the stack down once its slot goes", async () => {
    const [first, second] = [await newRun(), await newRun()];
    const host = hostOf();
    const stacks = stacksOf([webLike('web')], host);
    const environments = runEnvironments(stacks.providers, quiet);
    const request = { project: 'web', runId: first, checkout: `/srv/slots/${first}`, signal };
    expect(await environments.acquire(request)).toMatchObject({ ok: true });
    const context = checksContext(environments, host);
    const slot = { path: join(root, 'slots', second), base: 'b'.repeat(40) };
    await mkdir(slot.path, { recursive: true });
    const check = checksOf(context)(slot);
    expect(await check({ name: 'live', run: 'bun run live' }, signal)).toMatchObject({ ok: true });
    const remove = releaseBefore(
      environments,
      releaseBefore(stacks, async () => undefined),
    );
    await remove(second);
    await remove(second);
    expect(host.log).toEqual([
      'up web 1',
      'health web 1',
      'up web 2',
      'health web 2',
      'check bun run live API_URL=http://127.0.0.1:4000',
      'down web 2',
    ]);
    expect(await heldLease(fresh.database, first)).toEqual(ok({ project: 'web', slot: 1 }));
  });

  test("after a worker restarts, gets the run's stored slot again and still takes its stack down", async () => {
    const [run, other] = [await newRun(), await newRun()];
    const request = { project: 'kept', runId: run, checkout: `/srv/slots/${run}`, signal };
    const before = hostOf();
    const first = stacksOf([webLike('kept')], before);
    expect(await providerOf(first, 'kept').acquire({ ...request, runId: other })).toMatchObject({
      ok: true,
    });
    expect(await providerOf(first, 'kept').acquire(request)).toMatchObject({ ok: true });
    const after = hostOf();
    const restarted = stacksOf([webLike('kept')], after, { diskBytes: 0, memoryBytes: 0 });
    const again = await providerOf(restarted, 'kept').acquire(request);
    expect(again.ok && again.value.variables).toEqual({
      API_URL: 'http://127.0.0.1:4000',
      STACK: 'acme-2',
    });
    await restarted.release(run);
    await restarted.release(run);
    expect(after.log).toEqual(['up kept 2', 'health kept 2', 'down kept 2']);
    expect(await heldLease(fresh.database, run)).toEqual(ok(undefined));
  });
});

describe('a verify of a run with a stack', () => {
  test("starts the run's own stack again, and one on a free slot when its slot went to another run meanwhile", async () => {
    const [run, other] = [await newRun(), await newRun()];
    const host = hostOf();
    const stacks = stacksOf([webLike('again')], host);
    const environments = runEnvironments(stacks.providers, quiet);
    const request = { project: 'again', runId: run, checkout: `/srv/slots/${run}`, signal };
    await environments.acquire(request);
    expect(await environments.fresh(request)).toMatchObject({
      value: { API_URL: 'http://127.0.0.1:3000' },
    });
    await stacks.release(run);
    await environments.acquire({ ...request, runId: other });
    expect(await environments.fresh(request)).toMatchObject({
      value: { API_URL: 'http://127.0.0.1:4000' },
    });
    expect(host.log.filter((line) => line.startsWith('up'))).toEqual([
      'up again 1',
      'up again 1',
      'up again 1',
      'up again 2',
    ]);
    expect(await heldLease(fresh.database, other)).toEqual(ok({ project: 'again', slot: 1 }));
  });
});

describe('a stack that cannot be given', () => {
  const one = stacked('solo', {
    pool: 1,
    environment: { API_URL: 'http://127.0.0.1:{port:3000}' },
  });

  /**
   * Asks a provider for a run's stack.
   * @param stacks The stacks.
   * @param project The project.
   * @param run The run.
   * @returns The provider's answer's error code, or undefined when it gave a stack.
   */
  async function codeOf(stacks: Stacks, project: string, run: RunId): Promise<string | undefined> {
    const request = { project, runId: run, checkout: `/srv/slots/${run}`, signal };
    const lease = await providerOf(stacks, project).acquire(request);
    return lease.ok ? undefined : lease.error.code;
  }

  test('answers error_stack_pool_full once every slot is leased, and error_stack_room_short before any lease', async () => {
    const [holder, waiting, short] = [await newRun(), await newRun(), await newRun()];
    const host = hostOf();
    expect(await codeOf(stacksOf([one], host), 'solo', holder)).toBeUndefined();
    expect(await codeOf(stacksOf([one], host), 'solo', waiting)).toBe('error_stack_pool_full');
    const roomy = webLike('roomy');
    const tight = stacksOf([roomy], host, {
      diskBytes: 10 * 1024 ** 3,
      memoryBytes: plenty.memoryBytes,
    });
    expect(await codeOf(tight, 'roomy', short)).toBe('error_stack_room_short');
    const lowMemory = stacksOf([roomy], host, {
      diskBytes: plenty.diskBytes,
      memoryBytes: 1024 ** 3,
    });
    expect(await codeOf(lowMemory, 'roomy', short)).toBe('error_stack_room_short');
    expect(await heldLease(fresh.database, short)).toEqual(ok(undefined));
    expect(host.log).toEqual(['up solo 1', 'health solo 1']);
    await stacksOf([one], host).release(holder);
  });

  test('answers error_stack_helper_failed when up or health fails, and error_stack_unhealthy when health never comes', async () => {
    const cases = [
      { answers: { up: [1] }, code: 'error_stack_helper_failed' },
      { answers: { health: [64] }, code: 'error_stack_helper_failed' },
      { answers: { health: [75] }, code: 'error_stack_unhealthy' },
    ];
    const timed = stacked('timed', {
      health_timeout_seconds: 1,
      environment: { API_URL: 'http://127.0.0.1:{port:3000}' },
    });
    for (const { answers, code } of cases) {
      const run = await newRun();
      const stacks = stacksOf([timed], hostOf(answers));
      expect(await codeOf(stacks, 'timed', run)).toBe(code);
      await stacks.release(run);
    }
  });

  test('refuses a run an outside author started, or one whose trust is unknown, before any lease or helper call', async () => {
    const host = hostOf();
    const stacks = stacksOf([one], host);
    for (const input of [{ trust: 'outside' }, {}]) {
      const run = await newRun(input);
      expect(await codeOf(stacks, 'solo', run)).toBe('error_stack_untrusted');
      expect(await heldLease(fresh.database, run)).toEqual(ok(undefined));
    }
    expect(host.log).toEqual([]);
  });

  test('answers error_stack_ports_public when the helper took a stack down for a port published beyond loopback', async () => {
    const run = await newRun();
    const open = stacked('open', { environment: { API_URL: 'http://127.0.0.1:{port:3000}' } });
    const host = hostOf({ up: [65] });
    const stacks = stacksOf([open], host);
    expect(await codeOf(stacks, 'open', run)).toBe('error_stack_ports_public');
    expect(host.log).toEqual(['up open 1']);
    await stacks.release(run);
  });

  test('keeps a worker from starting when two slots of a pool would share a port', () => {
    const clashing = stacked('clash', {
      pool: 2,
      stride: 1,
      environment: { R: '{port:3000}-{port:3001}' },
    });
    const built = stackEnvironments([clashing, one], {
      database: fresh.database,
      effects: hostOf().effects,
      room: async () => plenty,
      pauseMilliseconds: 10,
      callMilliseconds: 60_000,
      logger: quiet,
    });
    expect(built).toMatchObject({ ok: false, error: [{ code: 'error_stack_ports_clash' }] });
  });

  test('logs why the helper could not take a stack down', async () => {
    const run = await newRun();
    const logger = listening();
    const stacks = stacksOf([webLike('stuck')], hostOf({ down: [1] }), plenty, logger);
    const request = { project: 'stuck', runId: run, checkout: `/srv/slots/${run}`, signal };
    expect(await providerOf(stacks, 'stuck').acquire(request)).toMatchObject({ ok: true });
    await stacks.release(run);
    expect(logger.lines).toContainEqual({
      level: 'warn',
      message: 'stack release failed',
      fields: {
        run,
        code: 'error_stack_helper_failed',
        reason: expect.stringContaining('down said no'),
      },
    });
  });

  test('logs why the screenshots of a stack could not be taken, and still answers the failure', async () => {
    const run = await newRun();
    const logger = listening();
    const shooting = stacked('shots', {
      environment: { APP_PORT: '{port:3000}' },
      screenshots: [{ name: 'home', port_variable: 'APP_PORT', path: '/' }],
    });
    const stacks = stacksOf([shooting], hostOf({ health: [0, 75] }), plenty, logger);
    const request = { project: 'shots', runId: run, checkout: `/srv/slots/${run}`, signal };
    expect(await providerOf(stacks, 'shots').acquire(request)).toMatchObject({ ok: true });
    const provider = stacks.evidence.get(screenshotMount);
    if (provider === undefined) throw new Error('the stacks must take screenshots');
    const asked: EvidenceRequest = {
      runId: run,
      repository: 'acme/shots',
      checkout: `/srv/slots/${run}`,
      changedPaths: [],
      variables: {},
      settings: {},
      sandbox: { run: () => Promise.reject(new Error('unused')) },
      signal,
    };
    expect(await provider.collect(asked)).toMatchObject({
      ok: false,
      error: { code: 'error_stack_helper_failed' },
    });
    expect(logger.lines).toContainEqual({
      level: 'warn',
      message: 'stack screenshot failed',
      fields: {
        run,
        code: 'error_stack_helper_failed',
        reason: expect.stringContaining('health said no'),
      },
    });
    await stacks.release(run);
  });

  test('answers the slot environment failure through the run environments, so the verify fails with it', async () => {
    const run = await newRun();
    const failing = stacked('failing', {
      environment: { API_URL: 'http://127.0.0.1:{port:3000}' },
    });
    const stacks = stacksOf([failing], hostOf({ up: [1] }));
    const environments = runEnvironments(stacks.providers, quiet);
    const request = { project: 'failing', runId: run, checkout: '/srv/slots/x', signal };
    expect(await environments.acquire(request)).toMatchObject({
      ok: false,
      error: { code: 'error_slot_environment_failed' },
    });
    await stacks.release(run);
  });
});

/**
 * Builds a checks context over the fake host, whose every checkout is of project web.
 * @param environments The runs' slot environments.
 * @param host The fake host.
 * @returns The context.
 */
function checksContext(
  environments: ReturnType<typeof runEnvironments>,
  host: Host,
): ChecksContext {
  return {
    sessionRoot: '/srv/sessions',
    searchPath: '/usr/bin:/bin',
    registryProxyUrl: 'http://127.0.0.1:7002',
    effects: host.effects,
    secrets: [],
    facts: async () => everything,
    checkout: {
      slots: {
        create: async (id) => ok({ runId: id, path: join(root, 'copies', id) }),
        check: async (id) => ok({ runId: id, path: join(root, 'slots', id) }),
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
          repository: { name: 'acme/web', url: 'https://example.com/acme/web' },
          project: 'web',
        }),
      runsRoot: join(root, 'runs'),
    },
    logger: quiet,
    environments,
  };
}
