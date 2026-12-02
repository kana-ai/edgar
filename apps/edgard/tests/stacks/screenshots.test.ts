import { describe, expect, test } from 'bun:test';
import { err, ok, type EvidenceRequest, RunEvidence, runId, type RunId } from '@edgar/core';
import type { DatabaseFailure } from '@edgar/database';
import { stackHelper } from '@edgar/runtime';
import { captureRoot, stackUser } from '../../src/stacks/helper';
import { screenshotEvidence, type ScreenshotContext } from '../../src/stacks/screenshots';
import type { StackSection } from '../../src/stacks/template';

const run: RunId = runId.parse('0195f0a0-0000-7000-8000-0000000000b2');
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

const stack: StackSection = {
  pool: 2,
  stride: 1000,
  health_timeout_seconds: 60,
  environment: { WEB_PORT: '{port:3000}', API_URL: 'http://127.0.0.1:{port:4000}' },
  needs: { disk_gb: 0, memory_gb: 0 },
  screenshots: [
    { name: 'home', port_variable: 'WEB_PORT', path: '/' },
    { name: 'settings-dark', port_variable: 'WEB_PORT', path: '/settings?theme=dark' },
  ],
};

interface World {
  readonly calls: string[];
  readonly reads: string[];
  exits: Record<string, number>;
  failing: string | undefined;
  signals: AbortSignal[];
  lease: { readonly project: string; readonly slot: number } | undefined;
  readable: boolean;
  readonly logged: string[];
  readonly holders: string[];
}

function worldOf(): { readonly world: World; readonly context: ScreenshotContext } {
  const world: World = {
    calls: [],
    reads: [],
    exits: {},
    failing: undefined,
    signals: [],
    lease: { project: 'web', slot: 2 },
    readable: true,
    logged: [],
    holders: [],
  };
  const context: ScreenshotContext = {
    callMilliseconds: 60_000,
    effects: {
      capture: async (argv, _input, signal) => {
        world.calls.push(argv.slice(5).join(' '));
        world.signals.push(signal);
        const refused = world.failing !== undefined && argv[9] === world.failing;
        const code = refused ? 64 : (world.exits[argv[5] ?? ''] ?? 0);
        return { code, output: 'edgar-stack-run: no page\n' };
      },
    },
    held: async (holder) => {
      world.holders.push(holder);
      return ok(world.lease);
    },
    read: async (path) => {
      world.reads.push(path);
      return world.readable ? ok(png) : err('EACCES: permission denied');
    },
    logger: {
      log: (level, message, fields) => {
        world.logged.push(`${level} ${message} ${JSON.stringify(fields)}`);
      },
    },
  };
  return { world, context };
}

const request: EvidenceRequest = {
  runId: run,
  repository: 'octo/example',
  checkout: `/slots/${run}`,
  changedPaths: ['src/page.tsx'],
  variables: {},
  settings: {},
  sandbox: { run: () => Promise.reject(new Error('unused')) },
  signal: new AbortController().signal,
};

async function codeOf(context: ScreenshotContext): Promise<string | undefined> {
  const collected = await screenshotEvidence(new Map([['web', stack]]), context).collect(request);
  return collected.ok ? undefined : collected.error.code;
}

describe('screenshotEvidence', () => {
  test("checks the run's stack is healthy, captures each page on the slot's own port, and shows each image as evidence", async () => {
    const { world, context } = worldOf();
    const collected = await screenshotEvidence(new Map([['web', stack]]), context).collect(request);
    expect(collected).toEqual(
      ok({
        section:
          '### Screenshots\n\n![home](evidence:home.png)\n![settings-dark](evidence:settings-dark.png)',
        files: [
          { name: 'home.png', contents: png },
          { name: 'settings-dark.png', contents: png },
        ],
      }),
    );
    expect(world.calls).toEqual([
      `health web 2 ${run}`,
      `capture web 2 ${run} home 4000 /`,
      `capture web 2 ${run} settings-dark 4000 /settings?theme=dark`,
    ]);
    expect(world.reads).toEqual([
      `${captureRoot}/${run}/home.png`,
      `${captureRoot}/${run}/settings-dark.png`,
    ]);
    expect(RunEvidence.safeParse(collected.ok ? collected.value : undefined).success).toBe(true);
  });

  test('looks up the lease of the run whose checkout a retry works in, and takes its screenshots on that run', async () => {
    const { world, context } = worldOf();
    const retry = runId.parse('01900000-0000-7000-8000-0000000000ff');
    const collected = await screenshotEvidence(new Map([['web', stack]]), context).collect({
      ...request,
      runId: retry,
    });
    expect(collected.ok).toBe(true);
    expect(world.holders).toEqual([run]);
    expect(world.calls).toEqual([
      `health web 2 ${run}`,
      `capture web 2 ${run} home 4000 /`,
      `capture web 2 ${run} settings-dark 4000 /settings?theme=dark`,
    ]);
  });

  test('keeps the screenshots it took when one fails, and names the one it could not take', async () => {
    const { world, context } = worldOf();
    world.failing = 'home';
    const collected = await screenshotEvidence(new Map([['web', stack]]), context).collect(request);
    expect(collected).toEqual(
      ok({
        section:
          '### Screenshots\n\n![settings-dark](evidence:settings-dark.png)\n\n- home was not taken (`error_stack_helper_failed`).',
        files: [{ name: 'settings-dark.png', contents: png }],
      }),
    );
    expect(world.logged).toEqual([
      `warn stack screenshot failed ${JSON.stringify({
        run,
        shot: 'home',
        code: 'error_stack_helper_failed',
        reason:
          'The stack helper failed to capture slot 2 of project web (exit 64): edgar-stack-run: no page',
      })}`,
    ]);
  });

  test("stops the helper's calls when the step that asked for them is stopped", async () => {
    const { world, context } = worldOf();
    const stop = new AbortController();
    await screenshotEvidence(new Map([['web', stack]]), context).collect({
      ...request,
      signal: stop.signal,
    });
    stop.abort();
    expect(world.signals.length).toBe(3);
    expect(world.signals.every((signal) => signal.aborted)).toBe(true);
  });

  test('takes only the screenshots whose paths the change touched, and runs nothing when it touched none', async () => {
    const { world, context } = worldOf();
    const gated: StackSection = {
      ...stack,
      screenshots: [
        { name: 'home', port_variable: 'WEB_PORT', path: '/', paths: ['src/**'] },
        { name: 'docs', port_variable: 'WEB_PORT', path: '/docs', paths: ['docs/**'] },
      ],
    };
    const touched = await screenshotEvidence(new Map([['web', gated]]), context).collect(request);
    expect(touched.ok ? touched.value.files.map((file) => file.name) : []).toEqual(['home.png']);
    world.calls.length = 0;
    const untouched = await screenshotEvidence(new Map([['web', gated]]), context).collect({
      ...request,
      changedPaths: ['README.md'],
    });
    expect(untouched).toEqual(ok({ section: '', files: [] }));
    expect(world.calls).toEqual([]);
  });

  test('runs the helper through sudo as the stack user', async () => {
    const argvs: (readonly string[])[] = [];
    const { context } = worldOf();
    const watched: ScreenshotContext = {
      ...context,
      effects: {
        capture: async (argv, input, signal) => {
          argvs.push(argv);
          return context.effects.capture(argv, input, signal);
        },
      },
    };
    await screenshotEvidence(new Map([['web', stack]]), watched).collect(request);
    expect(
      argvs.every(
        (argv) => argv.slice(0, 5).join(' ') === `sudo -n -u ${stackUser} ${stackHelper}`,
      ),
    ).toBe(true);
  });

  test('shows nothing and runs nothing for a run with no stack, or a project that takes no screenshots', async () => {
    const { world, context } = worldOf();
    world.lease = undefined;
    const none = await screenshotEvidence(new Map([['web', stack]]), context).collect(request);
    world.lease = { project: 'web', slot: 1 };
    const plain = { ...stack, screenshots: [] };
    const quiet = await screenshotEvidence(new Map([['web', plain]]), context).collect(request);
    expect(none).toEqual(ok({ section: '', files: [] }));
    expect(quiet).toEqual(ok({ section: '', files: [] }));
    expect(world.calls).toEqual([]);
  });

  test('takes no screenshot of a stack that is not healthy', async () => {
    const { world, context } = worldOf();
    world.exits = { health: 75 };
    expect(await codeOf(context)).toBe('error_stack_helper_failed');
    expect(world.calls).toEqual([`health web 2 ${run}`]);
    expect(world.logged).toEqual([
      `warn stack screenshot failed ${JSON.stringify({
        run,
        code: 'error_stack_helper_failed',
        reason:
          'The stack helper failed to health slot 2 of project web (exit 75): edgar-stack-run: no page',
      })}`,
    ]);
  });

  test('names a capture the helper refused, and an image it cannot read', async () => {
    const refused = worldOf();
    refused.world.exits = { capture: 64 };
    expect(await codeOf(refused.context)).toBe('error_stack_helper_failed');
    expect(refused.world.reads).toEqual([]);
    expect(refused.world.logged.map((line) => /"shot":"([a-z-]+)"/.exec(line)?.[1])).toEqual([
      'home',
      'settings-dark',
    ]);
    const unreadable = worldOf();
    unreadable.world.readable = false;
    expect(await codeOf(unreadable.context)).toBe('error_stack_capture_unreadable');
  });

  test('names a lease it cannot read as the database failure it is', async () => {
    const { world, context } = worldOf();
    const failure: DatabaseFailure = {
      code: 'error_database_unavailable',
      kind: 'unavailable',
      message: 'The database is not reachable.',
      fix: 'Start the database.',
      retry: 'temporary',
      progress: 'not_sent',
      vendorCode: undefined,
      constraint: undefined,
      cause: undefined,
    };
    const failing: ScreenshotContext = { ...context, held: async () => err(failure) };
    const collected = await screenshotEvidence(new Map([['web', stack]]), failing).collect(request);
    expect(collected.ok ? undefined : collected.error.code).toBe('error_database_unavailable');
    expect(world.calls).toEqual([]);
  });
});
