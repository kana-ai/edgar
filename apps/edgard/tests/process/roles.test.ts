import { WorkspaceFile } from '@edgar/configuration';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { createLogger } from '../../src/process/logger';
import { parseRole, startRole, workerCount, type RoleContext } from '../../src/process/roles';

/**
 * Builds a role context with no workspace, listening on a free port.
 * @returns The context.
 */
function bareContext(): RoleContext {
  return {
    configuration: {
      root: '/missing',
      hostname: '127.0.0.1',
      port: 0,
      release: 'test',
      socket: undefined,
      sessions: undefined,
      web: undefined,
      publicAddress: undefined,
      timeZone: 'UTC',
      watchdogKilled: undefined,
    },
    environment: {},
    workspace: {
      workspace: undefined,
      checks: [{ name: 'workspace', status: 'fail', detail: 'no edgar.toml' }],
    },
    logger: createLogger(() => undefined),
    fatal: (thrown) => {
      throw new Error('a role failed', { cause: thrown });
    },
  };
}

const health = z.object({ ok: z.boolean(), failing: z.array(z.string()) });

describe('parseRole', () => {
  test.each([
    [[], 'all'],
    [['serve'], 'serve'],
    [['work'], 'work'],
    [['all'], 'all'],
    [['workers'], 'workers'],
  ] as const)('reads %p as %s', (args, role) => {
    expect(parseRole(args)).toEqual({ ok: true, value: role });
  });

  test.each([[['api']], [['serve', 'work']], [['']]])('refuses %p', (args) => {
    expect(parseRole(args)).toMatchObject({
      ok: false,
      error: { code: 'error_configuration_invalid' },
    });
  });
});

describe('workerCount', () => {
  test('resolves the workspace setting', () => {
    const file = WorkspaceFile.parse({ workspace: { name: 'team' }, workers: { processes: 5 } });
    expect(
      workerCount({ workspace: { workspace: { root: '/w', file, projects: [] }, checks: [] } }),
    ).toBe(5);
  });
});

describe('startRole', () => {
  test('refuses to run a worker without a workspace, naming the engine', async () => {
    expect(await startRole('work', bareContext())).toMatchObject({
      ok: false,
      error: { part: 'engine', details: ['the workspace did not load'] },
    });
  });

  test('serves health without an engine line and stops', async () => {
    const started = await startRole('serve', bareContext());
    if (!started.ok || started.value.url === undefined) throw new Error('serve did not start');
    const answer = await fetch(new URL('/health', started.value.url));
    const body = health.parse(await answer.json());
    await started.value.stop();
    expect(answer.status).toBe(503);
    expect(body).toEqual({ ok: false, failing: ['workspace'] });
  });
});
