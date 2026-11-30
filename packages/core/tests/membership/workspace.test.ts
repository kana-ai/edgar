import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { errors } from '../../src/error';
import {
  defineExtension,
  err,
  ok,
  problem,
  workspaceMembership,
  type MembershipIntent,
  type MountContext,
} from '../../src/index';

const host: MountContext = { environment: {}, fetch: async () => new Response(null) };
const identity = { subject: 'subject-ada', email: 'ada@example.com' };
const asked: string[] = [];

const gate = defineExtension({
  name: 'gate',
  version: '1.0.0',
  options: z.strictObject({ admits: z.boolean() }),
  environment: z.object({}),
  membership: (context) => ({
    admit: async (_identity, intent: MembershipIntent) => {
      asked.push(`${context.mountId}:${intent}`);
      return context.options.admits
        ? ok(undefined)
        : err(problem(errors, 'error_secret_name_invalid'));
    },
  }),
});

const plain = defineExtension({
  name: 'plain',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
});

const broken = defineExtension({
  name: 'broken',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  membership: () => {
    throw new Error('the gate cannot be built');
  },
});

describe('workspaceMembership', () => {
  test('has no gate when no mount provides one', () => {
    expect(workspaceMembership([plain()], host)).toEqual({ ok: true, value: undefined });
  });

  test('admits only when every gate admits, asking them in mount order', async () => {
    asked.length = 0;
    const built = workspaceMembership(
      [gate({ admits: true }, { id: 'first' }), gate({ admits: true }, { id: 'second' })],
      host,
    );
    const admitted = built.ok ? await built.value?.admit(identity, 'join') : undefined;
    expect([admitted, asked]).toEqual([
      { ok: true, value: undefined },
      ['first:join', 'second:join'],
    ]);
  });

  test('stops at the first refusal and answers it', async () => {
    asked.length = 0;
    const built = workspaceMembership(
      [gate({ admits: false }, { id: 'first' }), gate({ admits: true }, { id: 'second' })],
      host,
    );
    const refused = built.ok ? await built.value?.admit(identity, 'accept_invitation') : undefined;
    expect([refused, asked]).toMatchObject([
      { ok: false, error: { code: 'error_secret_name_invalid' } },
      ['first:accept_invitation'],
    ]);
  });

  test('refuses to start when a gate cannot be built', () => {
    const built = workspaceMembership([broken()], host);
    expect(built.ok ? [] : built.error.map((found) => found.code)).toEqual([
      'error_capability_invalid',
    ]);
  });
});
