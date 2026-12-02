import { err, memberId, ok, problem } from '@edgar/core';
import { anthropic } from '@edgar/extension-anthropic';
import { openai } from '@edgar/extension-openai';
import type { AuditEntry } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import type { AuditKeeping } from '../../src/handlers/audit';
import { errors } from '../../src/error';
import {
  createWorkspaceKeys,
  createWorkspaceKeysTest,
  type KeyChecks,
  type WorkspaceKeysDependencies,
} from '../../src/handlers/keys';
import { answerRoute, type PipelineOptions } from '../../src/http/pipeline';
import { contextOf } from './seed';

const token = 'sentinel-token-Ab1c';
const apiKey = 'sk-sentinel-key-Qz9w';

/**
 * Builds the handlers' dependencies over a fake provider that answers each call with the next status.
 * @param modelVariables The model variables.
 * @param statuses The statuses the provider answers, in order.
 * @returns The dependencies, the values the provider was sent, and the entries kept in the audit log.
 */
function fakeOf(
  modelVariables: Readonly<Record<string, string>>,
  statuses: readonly number[] = [200],
): {
  readonly dependencies: WorkspaceKeysDependencies & AuditKeeping;
  readonly sent: string[];
  readonly logged: AuditEntry[];
} {
  const sent: string[] = [];
  const logged: AuditEntry[] = [];
  const keyChecks: KeyChecks = new Map();
  const upstream = async (_url: string, init: RequestInit) => {
    sent.push(new Headers(init.headers).get('authorization') ?? '');
    const status = statuses[sent.length - 1] ?? 200;
    return new Response('{}', { status, headers: { 'retry-after': '60' } });
  };
  const keepAudit = async (entries: readonly AuditEntry[]) => {
    logged.push(...entries);
    return ok(undefined);
  };
  return {
    dependencies: {
      modelVariables,
      upstream,
      providers: [anthropic, openai],
      keyChecks,
      keepAudit,
    },
    sent,
    logged,
  };
}

/**
 * Lists the keys through the handler.
 * @param dependencies The dependencies.
 * @returns The keys.
 */
async function listed(dependencies: WorkspaceKeysDependencies) {
  const context = await contextOf('ada@example.com', { default_role: 'admin' });
  const answer = await createWorkspaceKeys(dependencies)({}, context);
  if (!answer.ok) throw new Error(answer.error.code);
  return answer.value.keys;
}

/**
 * Tests one key through the handler.
 * @param dependencies The dependencies.
 * @param keyId The variable.
 * @returns The handler's answer.
 */
async function tested(
  dependencies: WorkspaceKeysDependencies & AuditKeeping,
  keyId: 'CLAUDE_CODE_OAUTH_TOKEN' | 'CLAUDE_CODE_OAUTH_TOKENS' | 'OPENAI_API_KEY',
) {
  const context = await contextOf('ada@example.com', { default_role: 'admin' });
  return createWorkspaceKeysTest(dependencies)({ keyId }, context);
}

describe('createWorkspaceKeys', () => {
  test('lists every variable, set or not, untested, and never a value or any part of one', async () => {
    const { dependencies } = fakeOf({ CLAUDE_CODE_OAUTH_TOKEN: token, OPENAI_API_KEY: apiKey });
    const keys = await listed(dependencies);
    expect(keys.map((key) => [key.variable, key.label, key.set, key.check])).toEqual([
      ['CLAUDE_CODE_OAUTH_TOKEN', 'Claude subscription', true, null],
      ['CLAUDE_CODE_OAUTH_TOKENS', 'Claude subscription', false, null],
      ['ANTHROPIC_API_KEY', 'Anthropic API key', false, null],
      ['OPENAI_API_KEY', 'OpenAI API key', true, null],
    ]);
    const text = JSON.stringify(keys);
    for (const part of ['sentinel', 'Ab1c', 'Qz9w']) expect(text).not.toContain(part);
  });

  test('keeps the last test of a key for the list', async () => {
    const { dependencies } = fakeOf({ OPENAI_API_KEY: apiKey }, [401]);
    await tested(dependencies, 'OPENAI_API_KEY');
    const openai = (await listed(dependencies)).find((key) => key.variable === 'OPENAI_API_KEY');
    expect(openai?.check?.state).toBe('broken');
  });
});

describe('createWorkspaceKeysTest', () => {
  test('sends the key from the environment and answers that it works, without its value', async () => {
    const { dependencies, sent } = fakeOf({ OPENAI_API_KEY: apiKey });
    const answer = await tested(dependencies, 'OPENAI_API_KEY');
    expect(sent).toEqual([`Bearer ${apiKey}`]);
    expect(answer.ok ? answer.value.check?.state : answer.error.code).toBe('active');
    expect(JSON.stringify(answer)).not.toContain('Qz9w');
  });

  test('marks a key the provider rate limits as limited until its reset', async () => {
    const { dependencies } = fakeOf({ OPENAI_API_KEY: apiKey }, [429]);
    const answer = await tested(dependencies, 'OPENAI_API_KEY');
    const check = answer.ok ? answer.value.check : undefined;
    expect([check?.state, typeof check?.limitedUntil]).toEqual(['limited', 'string']);
  });

  test('tests each token of a list and marks the list refused when one is', async () => {
    const { dependencies, sent } = fakeOf(
      { CLAUDE_CODE_OAUTH_TOKENS: `${token}, other-token-1\n${token}` },
      [200, 401],
    );
    const answer = await tested(dependencies, 'CLAUDE_CODE_OAUTH_TOKENS');
    expect([sent.length, answer.ok ? answer.value.check?.state : answer.error.code]).toEqual([
      2,
      'broken',
    ]);
  });

  test('keeps what a test found in the audit log by the variable, never the value', async () => {
    const { dependencies, logged } = fakeOf({ OPENAI_API_KEY: apiKey }, [401]);
    await tested(dependencies, 'OPENAI_API_KEY');
    expect(logged).toEqual([
      {
        actor: memberId.parse('0195f0a0-0000-7000-8000-000000000001'),
        action: 'key.tested',
        target: 'OPENAI_API_KEY',
        detail: { result: 'refused' },
      },
    ]);
    expect(JSON.stringify(logged)).not.toContain('Qz9w');
  });

  test('answers the failure when the audit log does not keep the test', async () => {
    const { dependencies } = fakeOf({ OPENAI_API_KEY: apiKey });
    const answer = await tested(
      {
        ...dependencies,
        keepAudit: async () =>
          err(problem(errors, 'error_settings_unwritable', { reason: 'database down' })),
      },
      'OPENAI_API_KEY',
    );
    expect(answer.ok ? 'ok' : answer.error.code).toBe('error_settings_unwritable');
  });

  test('refuses a key the environment does not set, and calls no provider', async () => {
    const { dependencies, sent } = fakeOf({ CLAUDE_CODE_OAUTH_TOKEN: ' ' });
    const answer = await tested(dependencies, 'CLAUDE_CODE_OAUTH_TOKEN');
    expect([answer.ok ? 'ok' : answer.error.code, sent.length]).toEqual([
      'error_workspace_key_unset',
      0,
    ]);
  });

  test('refuses a variable no mounted provider reads, and calls no provider', async () => {
    const { dependencies, sent } = fakeOf({ OPENAI_API_KEY: apiKey });
    const answer = await tested({ ...dependencies, providers: [anthropic] }, 'OPENAI_API_KEY');
    expect([answer.ok ? 'ok' : answer.error.code, sent.length]).toEqual([
      'error_workspace_key_unset',
      0,
    ]);
  });

  test('lists only the variables of the mounted providers, in mount order', async () => {
    const { dependencies } = fakeOf({});
    const keys = await listed({ ...dependencies, providers: [openai, anthropic] });
    expect(keys.map((key) => [key.variable, key.provider, key.kind])).toEqual([
      ['OPENAI_API_KEY', 'openai', 'api_key'],
      ['CLAUDE_CODE_OAUTH_TOKEN', 'anthropic', 'subscription'],
      ['CLAUDE_CODE_OAUTH_TOKENS', 'anthropic', 'subscription'],
      ['ANTHROPIC_API_KEY', 'anthropic', 'api_key'],
    ]);
  });

  test('returns a failed check and keeps no result', async () => {
    const { dependencies } = fakeOf({ OPENAI_API_KEY: apiKey }, [500]);
    const answer = await tested(dependencies, 'OPENAI_API_KEY');
    expect([answer.ok ? 'ok' : answer.error.code, dependencies.keyChecks.size]).toEqual([
      'error_credential_check_failed',
      0,
    ]);
  });

  test('is refused to anyone but an admin', async () => {
    const { dependencies } = fakeOf({ OPENAI_API_KEY: apiKey });
    const operator = await contextOf('sam@example.com', { default_role: 'operator' });
    const options: PipelineOptions = {
      access: {
        authentications: [],
        members: async () =>
          ok({
            id: memberId.parse('0195f0a0-0000-7000-8000-000000000001'),
            roles: { workspace: 'operator', projects: new Map() },
          }),
        refused: () => undefined,
      },
      handlers: {
        workspaceKeys: createWorkspaceKeys(dependencies),
        workspaceKeysTest: createWorkspaceKeysTest(dependencies),
      },
      limits: {
        failures: { check: () => ({ ok: true }), take: () => ({ ok: true }) },
        member: { check: () => ({ ok: true }), take: () => ({ ok: true }) },
      },
      log: { log: () => undefined },
      maxBodyBytes: 1024,
    };
    const answers = await Promise.all([
      answerRoute('workspaceKeys', {}, operator, options),
      answerRoute('workspaceKeysTest', { keyId: 'OPENAI_API_KEY' }, operator, options),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([403, 403]);
  });
});
