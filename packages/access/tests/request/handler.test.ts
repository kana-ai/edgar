import { ProjectName } from '@edgar/configuration';
import { err, memberId, ok, problem, type Authentication, type Problem } from '@edgar/core';
import { errors as databaseErrors } from '@edgar/database';
import { describe, expect, test } from 'bun:test';
import { errors } from '../../src/error';
import { authorize } from '../../src/scope/authorize';
import { resolveScope, withAccess, type AccessDependencies } from '../../src/request/handler';
import type { ResolvedMember } from '../../src/request/member';

const member = memberId.parse('0195f0a0-0000-7000-8000-000000000001');
const admin = { id: member, roles: { workspace: 'admin', projects: new Map() } } as const;
const forged = problem(databaseErrors, 'error_database_unavailable');
const identity = { subject: 'subject-1', email: 'one@example.com' };
const taken = problem(errors, 'error_access_email_taken', { email: 'one@example.com' });
const corrupt = {
  code: 'error_database_corrupt_row',
  kind: 'internal',
  message: 'row x',
  fix: 'y',
} as const;

const accepting: Authentication = async () => ok(identity);
const refusing: Authentication = async () =>
  err({ code: 'error_iap_signature_invalid', kind: 'unauthenticated', message: 'bad', fix: 'x' });

/**
 * Builds the dependencies of one test and records what was refused.
 * @param overrides The dependencies that differ from an accepting setup.
 * @returns The dependencies and the refusal log.
 */
function setup(overrides: Partial<AccessDependencies> = {}) {
  const refusals: Problem[] = [];
  const dependencies: AccessDependencies = {
    authentications: [accepting],
    members: async () => ok(admin),
    refused: (refusal) => {
      refusals.push(refusal);
    },
    ...overrides,
  };
  const handler = withAccess(dependencies, async (_request, scope) =>
    Response.json({
      member: scope.key,
      retry: authorize(scope, 'run.retry', ProjectName.parse('web')).ok,
    }),
  );
  return { handler, refusals };
}

const request = new Request('http://localhost/v1/runs');

describe('withAccess', () => {
  test('marks a response with immutable headers no-store by building a new one', async () => {
    const dependencies: AccessDependencies = {
      authentications: [accepting],
      members: async () => ok(admin),
      refused: () => undefined,
    };
    const redirecting = withAccess(dependencies, async () =>
      Response.redirect('http://localhost/x'),
    );
    const response = await redirecting(request);
    expect([response.status, response.headers.get('cache-control')]).toEqual([302, 'no-store']);
  });

  test('runs the handler for a signed-in member with the roles member resolution gives, and marks it no-store', async () => {
    const response = await setup().handler(request);
    expect([response.status, response.headers.get('cache-control'), await response.json()]).toEqual(
      [200, 'no-store', { member, retry: true }],
    );
  });

  test('refuses an identity on a reserved domain before resolving any member', async () => {
    let resolved = 0;
    const reserved: Authentication = async () =>
      ok({ subject: 's-2', email: 'local@edgar.invalid' });
    const { handler, refusals } = setup({
      authentications: [reserved],
      members: async () => {
        resolved += 1;
        return ok(admin);
      },
    });
    const response = await handler(new Request('http://localhost/v1/account'));
    expect(response.status).not.toBe(200);
    expect(resolved).toBe(0);
    expect(refusals.map((refusal) => refusal.code)).toEqual(['error_access_reserved_email']);
  });

  test('answers 401 with a generic body and logs which check failed', async () => {
    const { handler, refusals } = setup({ authentications: [refusing] });
    const response = await handler(request);
    expect({
      status: response.status,
      body: await response.json(),
      logged: refusals.map((entry) => entry.code),
    }).toMatchObject({
      status: 401,
      body: { code: 'error_access_unauthenticated' },
      logged: ['error_iap_signature_invalid'],
    });
  });

  test.each([
    [
      'no authentication is mounted',
      { authentications: [] },
      401,
      { code: 'error_access_unauthenticated' },
    ],
    [
      'the first refuses and the next accepts',
      { authentications: [refusing, accepting] },
      200,
      { member },
    ],
    [
      'the member store is down',
      { members: async () => err(forged) },
      503,
      { code: 'error_access_unavailable' },
    ],
    [
      'the email belongs to another account',
      { members: async () => err(taken) },
      403,
      { code: 'error_access_refused' },
    ],
    [
      'a stored row is corrupt',
      { members: async () => err(corrupt) },
      503,
      { code: 'error_access_unavailable', message: 'Access cannot be checked right now.' },
    ],
    [
      'the member holds no role',
      {
        members: async () =>
          err(problem(errors, 'error_access_no_role', { email: 'one@example.com' })),
      },
      403,
      { code: 'error_access_no_role' },
    ],
  ])('when %s', async (_case, overrides: Partial<AccessDependencies>, status, body: object) => {
    const response = await setup(overrides).handler(request);
    expect({ status: response.status, body: await response.json() }).toMatchObject({
      status,
      body,
    });
  });
});

describe('resolveScope', () => {
  const web = ProjectName.parse('web');
  const operator: ResolvedMember = {
    id: member,
    roles: { workspace: 'admin', projects: new Map([[web, 'operator']]) },
  };

  test('caps an admin and operator at viewer when the proof only reads, so cancelling is denied and reading is allowed', async () => {
    const scope = await resolveScope(
      {
        authentications: [async () => ok({ ...identity, readOnly: true })],
        members: async () => ok(operator),
        refused: () => undefined,
      },
      request,
    );
    if (!scope.ok) throw new Error(scope.error.code);
    const cancel = authorize(scope.value, 'run.cancel', web);
    expect({
      workspace: scope.value.roleIn(undefined),
      project: scope.value.roleIn(web),
      read: authorize(scope.value, 'read', web).ok,
      cancel: cancel.ok ? 'allowed' : cancel.error.code,
    }).toEqual({
      workspace: 'viewer',
      project: 'viewer',
      read: true,
      cancel: 'error_access_denied',
    });
  });

  test('refuses a decision to a token sign-in that may write, and lets the same member decide when signed in otherwise', async () => {
    const scopeOf = (viaToken: boolean) =>
      resolveScope(
        {
          authentications: [async () => ok({ ...identity, readOnly: false, viaToken })],
          members: async () => ok(operator),
          refused: () => undefined,
        },
        request,
      );
    const [token, person] = await Promise.all([scopeOf(true), scopeOf(false)]);
    if (!token.ok || !person.ok) throw new Error('no scope');
    const codeOf = (result: ReturnType<typeof authorize>) =>
      result.ok ? 'allowed' : result.error.code;
    expect({
      answer: codeOf(authorize(token.value, 'question.answer', web)),
      approve: codeOf(authorize(token.value, 'approval.decide', web)),
      cancel: codeOf(authorize(token.value, 'run.cancel', web)),
      person: codeOf(authorize(person.value, 'question.answer', web)),
    }).toEqual({
      answer: 'error_access_token_decision',
      approve: 'error_access_token_decision',
      cancel: 'allowed',
      person: 'allowed',
    });
  });

  test('keeps the roles the member holds when the proof may write', async () => {
    const scope = await resolveScope(
      {
        authentications: [async () => ok({ ...identity, readOnly: false })],
        members: async () => ok(operator),
        refused: () => undefined,
      },
      request,
    );
    expect(scope.ok && authorize(scope.value, 'run.cancel', web).ok).toBe(true);
  });
});
