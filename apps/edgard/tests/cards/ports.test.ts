import { afterAll, describe, expect, test } from 'bun:test';
import { WorkspaceFile } from '@edgar/configuration';
import { ok, runId, type Forge } from '@edgar/core';
import {
  cardPorts,
  cardWorkflows,
  revisePorts,
  secretsOf,
  type CardContext,
} from '../../src/cards/ports';
import { runEnvironments } from '../../src/cards/environments';
import { unreachableDatabase } from '../handlers/seed';

const database = unreachableDatabase();

afterAll(async () => {
  await database.destroy();
});

const context: CardContext = {
  database,
  workspace: {
    root: '/w',
    file: WorkspaceFile.parse({ workspace: { name: 'team' } }),
    projects: [],
  },
  environment: {},
  settings: {
    sessionRoot: '/srv/sessions',
    slotsRoot: '/srv/slots',
    mirrorsRoot: '/srv/mirrors',
    runsRoot: '/srv/runs',
    guardRoot: '/srv/guard',
    cli: ['/usr/local/bin/edgar'],
    proxyPort: 0,
    registryTunnelPort: 0,
    searchPath: '/usr/bin:/bin',
  },
  forges: new Map<string, Forge>(),
  evidence: new Map(),
  silences: new Set<string>(),
  provenReasons: new Map(),
  git: {},
  registryProxyUrl: 'http://127.0.0.1:7002',
  logger: { log: () => undefined },
  environments: runEnvironments(new Map(), { log: () => undefined }),
};

const signal = new AbortController().signal;
const run = runId.parse('01980000-0000-7000-8000-000000000001');

/**
 * Builds a forge whose every call is a test bug, with the log read given.
 * @param log The forge's log read, or none.
 * @returns The forge.
 */
function forgeWith(log: Forge['log']): Forge {
  const unused = async (): Promise<never> => {
    throw new Error('the test called an unused forge call');
  };
  const forge: Forge = {
    head: unused,
    branch: unused,
    commit: unused,
    pull: unused,
    findPull: unused,
    openDraft: unused,
    checks: unused,
    rerun: unused,
    ready: unused,
  };
  return log === undefined ? forge : { ...forge, log };
}

describe('the card ports', () => {
  test('builds the card.to-pr, card.revise, card.answer, pr.review and document.write workflows from what the worker holds', () => {
    const workflows = cardWorkflows(context);
    expect(workflows.ok && workflows.value.map((workflow) => workflow.name)).toEqual([
      'card.to-pr',
      'card.revise',
      'card.answer',
      'pr.review',
      'document.write',
    ]);
  });

  test("reads a failing check's log through the forge mount the repository is pushed through", async () => {
    const asked: string[] = [];
    const reader = (mount: string) =>
      forgeWith(async (repository, check) => {
        asked.push(`${mount} ${repository} ${check}`);
        return ok(`lint failed on ${mount}`);
      });
    const forges = new Map([
      ['github', reader('github')],
      ['github-public', reader('github-public')],
    ]);
    const ports = revisePorts({ ...context, forges });
    const check = { id: '4003', name: 'lint', verdict: 'failed' } as const;
    expect(await ports.logTail('github-public', 'acme/web', check, signal)).toEqual(
      ok('lint failed on github-public'),
    );
    expect(asked).toEqual(['github-public acme/web 4003']);
  });

  test('refuses a log read when the mount is no forge or its forge reads no logs', async () => {
    const ports = revisePorts({ ...context, forges: new Map([['github', forgeWith(undefined)]]) });
    const check = { id: '4003', name: 'lint', verdict: 'failed' } as const;
    expect(await ports.logTail('gitlab', 'octo/web', check, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_forge_unresolved' },
    });
    expect(await ports.logTail('github', 'octo/web', check, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_forge_unresolved', retry: 'permanent', progress: 'not_sent' },
    });
  });

  test('reads the run limits from [limits], with the defaults when it is absent', () => {
    expect(cardPorts(context).limits).toEqual({
      maxAttempts: 3,
      maxRepairs: 3,
      ciWaitMinutes: 30,
      prsPerHour: 10,
      prsPerDay: 40,
      reviewPasses: 3,
      largeDiffLines: 200,
    });
    const file = WorkspaceFile.parse({
      workspace: { name: 'team' },
      limits: { prs_per_hour: 2, review_passes: 5, ci_wait_minutes: 45 },
    });
    const limited = cardPorts({ ...context, workspace: { ...context.workspace, file } });
    expect(limited.limits).toMatchObject({ prsPerHour: 2, reviewPasses: 5, ciWaitMinutes: 45 });
  });

  test('hands the forges through and tells the time', () => {
    const ports = cardPorts(context);
    expect(ports.forges).toBe(context.forges);
    expect(ports.now()).toBeInstanceOf(Date);
  });

  test('says in its log why evidence is missing', () => {
    const lines: unknown[] = [];
    const ports = cardPorts({
      ...context,
      logger: {
        log: (level, message, fields) => {
          lines.push([level, message, fields]);
        },
      },
    });
    ports.missed({ runId: run, step: 'evidence' }, 'screens', {
      code: 'error_evidence_late',
      message: 'no answer',
    });
    expect(lines).toEqual([
      [
        'warn',
        'evidence missing',
        { run, mount: 'screens', code: 'error_evidence_late', reason: 'no answer' },
      ],
    ]);
  });

  test('logs a run it waited on that stopped holding it as info, named with the run, never as a change not compared', () => {
    const lines: unknown[] = [];
    const ports = cardPorts({
      ...context,
      logger: {
        log: (level, message, fields) => {
          lines.push([level, message, fields]);
        },
      },
    });
    ports.unheld(
      { runId: run, step: 'claim' },
      {
        code: 'error_wait_released',
        message: '"Fix the export" no longer holds this run.',
      },
    );
    expect(lines).toEqual([
      [
        'info',
        'a run or pull request this one waited on stopped holding it',
        {
          run,
          step: 'claim',
          code: 'error_wait_released',
          reason: '"Fix the export" no longer holds this run.',
        },
      ],
    ]);
  });

  test('scans for the values of secret variables only', () => {
    expect(
      secretsOf({
        GITHUB_TOKEN: 'ghs-123456789',
        EDGAR_APPLICATION_DATABASE_URL: 'postgres://user:pass@host/edgar',
        ANTHROPIC_API_KEY: 'sk-ant-123',
        EMPTY_SECRET: '',
        EDGAR_SESSION_PATH: '/usr/local/bin',
        UNSET_TOKEN: undefined,
      }),
    ).toEqual(['ghs-123456789', 'postgres://user:pass@host/edgar', 'sk-ant-123']);
  });
});
