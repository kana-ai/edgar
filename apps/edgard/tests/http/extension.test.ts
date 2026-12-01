import { ProjectName } from '@edgar/configuration';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineExtension, err, memberId, ok, problem, type RouteRequest } from '@edgar/core';
import type { OutputOf } from '@edgar/contracts';
import { errors } from '../../src/error';
import {
  extensionEntries,
  matchExtension,
  serveExtensions,
  type ExtensionServing,
} from '../../src/http/extension';
import { createPipeline, type Handlers, type PipelineOptions } from '../../src/http/pipeline';
import { createLimiter } from '../../src/http/rate';

const member = memberId.parse('0195f0a0-0000-7000-8000-000000000001');

const account: OutputOf<'account'> = {
  email: 'one@example.com',
  name: null,
  role: 'viewer',
  waitingOnYou: 0,
  running: 0,
  projects: [],
  screens: [],
};

/** What the routes saw of their request, by test. */
const seen: { request: RouteRequest | undefined } = { request: undefined };

const notes = defineExtension({
  name: 'notes',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  routes: [
    {
      method: 'GET',
      path: '/notes/:noteId',
      role: 'viewer',
      input: z.strictObject({ noteId: z.string().max(10), view: z.string().optional() }),
      output: z.strictObject({ title: z.string() }),
      handle: async (input: { readonly noteId: string }, _context, request) => {
        seen.request = request;
        if (input.noteId === 'gone')
          return err(problem(errors, 'error_share_unknown', { mount: 'notes' }));
        return ok(input.noteId === 'bad' ? { title: 7 } : { title: `note ${input.noteId}` });
      },
    },
    {
      method: 'POST',
      path: '/drafts',
      role: 'operator',
      input: z.strictObject({ text: z.string() }),
      output: z.strictObject({ length: z.int() }),
      handle: async (input: { readonly text: string }) => ok({ length: input.text.length }),
    },
    {
      method: 'POST',
      path: '/publish',
      role: 'admin',
      input: z.strictObject({}),
      output: z.strictObject({ done: z.boolean() }),
      handle: async () => ok({ done: true }),
    },
  ],
});

const broken = defineExtension({
  name: 'broken',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({ BROKEN_KEY: z.string().min(1) }),
  routes: [
    {
      method: 'GET',
      path: '/items',
      role: 'viewer',
      input: z.strictObject({}),
      output: z.strictObject({}),
      handle: async () => ok({}),
    },
  ],
});

/**
 * Builds the pipeline options of one test, recording what it logged.
 * @param role The caller's workspace role.
 * @param local Whether every request is the local principal.
 * @returns The options and the log lines.
 */
function optionsOf(role: 'none' | 'viewer' | 'operator' | 'admin', local = false) {
  const lines: string[] = [];
  const handlers: Handlers = { account: async () => ok(account) };
  const options: PipelineOptions = {
    access: {
      authentications: [async () => ok({ subject: 'subject-1', email: 'one@example.com' })],
      members: async () =>
        ok({
          id: member,
          roles: {
            workspace: role,
            projects: new Map([[ProjectName.parse('web'), 'viewer' as const]]),
          },
        }),
      refused: () => undefined,
    },
    handlers,
    limits: {
      failures: createLimiter({ limit: 100, windowMs: 60_000, now: () => 0 }),
      member: createLimiter({ limit: 100, windowMs: 60_000, now: () => 0 }),
    },
    log: {
      log: (_level, message) => {
        lines.push(message);
      },
    },
    maxBodyBytes: 1024,
    ...(local ? { local: true } : {}),
  };
  return { options, lines };
}

/**
 * Builds the serving of the notes and broken mounts, whose ports record what they were asked.
 * @param lines Where a failed build is logged.
 * @returns The serving.
 */
function servingOf(lines: string[]): ExtensionServing {
  const log = {
    log: (_level: string, message: string) => {
      lines.push(message);
    },
  };
  const context = { environment: {}, fetch: async () => new Response(null) };
  return {
    entries: extensionEntries([notes(), broken()], context, log),
    name: async (scope) => ok(scope.principal.kind === 'local' ? 'local' : 'Ada'),
    write: async (mountId, _scope, order) =>
      ok({ runId: `${mountId}:${order.key}`, started: true }),
    writing: async (mountId, _scope, runId) =>
      err(problem(errors, 'error_writing_not_found', { run: runId, mount: mountId })),
    share: async (mountId) => ok({ token: 'a'.repeat(32), url: `/pub/x/${mountId}` }),
    unshare: async (mountId) => err(problem(errors, 'error_share_unknown', { mount: mountId })),
  };
}

/**
 * Sends a request through a pipeline with the extension routes behind it.
 * @param role The caller's workspace role.
 * @param path The path and query.
 * @param init The request options.
 * @param local Whether the request comes on the local socket.
 * @returns The status, the body and the log lines.
 */
async function send(
  role: 'none' | 'viewer' | 'operator' | 'admin',
  path: string,
  init: RequestInit = {},
  local = false,
) {
  const { options, lines } = optionsOf(role, local);
  const pipeline = createPipeline({
    ...options,
    fallback: serveExtensions(servingOf(lines), options),
  });
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  const response = await pipeline(
    new Request(`http://localhost${path}`, { ...init, headers }),
    '127.0.0.1',
  );
  const body: unknown = await response.json();
  return { status: response.status, body, lines };
}

describe('the extension routes', () => {
  test('a mount whose routes fail to build is logged and left out', () => {
    const lines: string[] = [];
    const serving = servingOf(lines);
    expect(serving.entries.map((entry) => `${entry.mountId} ${entry.route.path}`)).toEqual([
      'notes /notes/:noteId',
      'notes /drafts',
      'notes /publish',
    ]);
    expect(lines).toEqual(['extension_routes_failed']);
  });

  test('matches /v1/x/<mount><path> with its parameters, and nothing else', () => {
    const { entries } = servingOf([]);
    expect(matchExtension(entries, 'GET', '/v1/x/notes/notes/n%201')?.params).toEqual({
      noteId: 'n 1',
    });
    expect(matchExtension(entries, 'POST', '/v1/x/notes/notes/n1')).toBeUndefined();
    expect(matchExtension(entries, 'GET', '/v1/x/other/notes/n1')).toBeUndefined();
    expect(matchExtension(entries, 'GET', '/v2/x/notes/notes/n1')).toBeUndefined();
  });

  test('answers a viewer route with the query and the path parameters as input, and the caller', async () => {
    const answer = await send('viewer', '/v1/x/notes/notes/n1?view=full');
    expect(answer).toMatchObject({ status: 200, body: { ok: true, value: { title: 'note n1' } } });
    expect(seen.request?.caller).toEqual({ memberId: member, name: 'Ada', role: 'viewer' });
  });

  test('lets a member with only a project grant read a viewer route, as a viewer', async () => {
    expect((await send('none', '/v1/x/notes/notes/n1')).status).toBe(200);
    expect(seen.request?.caller.role).toBe('viewer');
  });

  test.each([
    ['viewer', '/v1/x/notes/drafts', '{"text":"hello"}', 403],
    ['operator', '/v1/x/notes/drafts', '{"text":"hello"}', 200],
    ['operator', '/v1/x/notes/publish', '{}', 403],
    ['admin', '/v1/x/notes/publish', '{}', 200],
  ] as const)('a workspace %s posting to %s gets %#', async (role, path, body, status) => {
    expect((await send(role, path, { method: 'POST', body })).status).toBe(status);
  });

  test('refuses input outside the route schema and answers an output outside it as internal', async () => {
    const input = await send('viewer', '/v1/x/notes/notes/n1?extra=1');
    expect(input).toMatchObject({ status: 400, body: { error: { code: 'invalid_input' } } });
    const output = await send('viewer', '/v1/x/notes/notes/bad');
    expect(output).toMatchObject({ status: 500, body: { error: { code: 'unavailable' } } });
    expect(output.lines).toContain('error_route_output_invalid');
  });

  test("answers a route's problem with its kind", async () => {
    const answer = await send('viewer', '/v1/x/notes/notes/gone');
    expect(answer).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });
  });

  test('refuses a body from another site, and an unknown extension path', async () => {
    const crossed = await send('admin', '/v1/x/notes/drafts', {
      method: 'POST',
      body: '{"text":"a"}',
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(crossed.status).toBe(403);
    expect((await send('admin', '/v1/x/notes/missing')).status).toBe(404);
  });

  test('serves the local principal as an admin named local, with no member id', async () => {
    const answer = await send('none', '/v1/x/notes/notes/n1', {}, true);
    expect(answer.status).toBe(200);
    expect(seen.request?.caller).toEqual({ memberId: undefined, name: 'local', role: 'admin' });
  });

  test("calls a core route as the caller, and refuses a name that is not one; the ports carry the route's mount", async () => {
    await send('viewer', '/v1/x/notes/notes/n1');
    const request = seen.request;
    if (request === undefined) throw new Error('the route did not run');
    expect(await request.call('account', {})).toEqual(ok(account));
    const unknown = await request.call('nothing', {});
    expect(!unknown.ok && unknown.error.code).toBe('error_extension_call_unknown');
    const refused = await request.call('account', { extra: 1 });
    expect(!refused.ok && refused.error.code).toBe('error_extension_call_refused');
    const unserved = await request.call('runsList', {});
    expect(!unserved.ok && unserved.error.code).toBe('error_extension_call_refused');
    const write = { project: 'web', key: 'k1', title: 'Notes', prompt: 'Write.' };
    expect(await request.write(write)).toEqual(ok({ runId: 'notes:k1', started: true }));
    expect(await request.share('text')).toEqual(ok({ token: 'a'.repeat(32), url: '/pub/x/notes' }));
    const unshared = await request.unshare('b'.repeat(32));
    expect(!unshared.ok && unshared.error.code).toBe('error_share_unknown');
    const writing = await request.writing('run-1');
    expect(!writing.ok && writing.error.code).toBe('error_writing_not_found');
  });

  test('passes on a core route problem as it is', async () => {
    const lines: string[] = [];
    const { options } = optionsOf('viewer');
    const failing: Handlers = {
      account: async () =>
        err(problem(errors, 'error_member_not_found', { email: 'x@example.com' })),
    };
    const serve = serveExtensions(servingOf(lines), { ...options, handlers: failing });
    await serve(new Request('http://localhost/v1/x/notes/notes/n1'), '127.0.0.1');
    const called = await seen.request?.call('account', {});
    expect(called !== undefined && !called.ok && called.error.code).toBe('error_member_not_found');
  });

  test('answers a core route whose output breaks its contract as a failed call', async () => {
    const lines: string[] = [];
    const { options } = optionsOf('viewer');
    const broken: Handlers = { account: async () => ok({ ...account, waitingOnYou: -1 }) };
    const serve = serveExtensions(servingOf(lines), { ...options, handlers: broken });
    await serve(new Request('http://localhost/v1/x/notes/notes/n1'), '127.0.0.1');
    const called = await seen.request?.call('account', {});
    expect(called !== undefined && !called.ok && called.error.code).toBe(
      'error_extension_call_failed',
    );
  });

  test("answers the caller's name failing to read as internal, before the route runs", async () => {
    const lines: string[] = [];
    const { options } = optionsOf('viewer');
    const serving = {
      ...servingOf(lines),
      name: async () => err(problem(errors, 'error_extension_call_failed', { route: 'name' })),
    };
    seen.request = undefined;
    const response = await serveExtensions(serving, options)(
      new Request('http://localhost/v1/x/notes/notes/n1'),
      '127.0.0.1',
    );
    expect(response.status).toBe(500);
    expect(seen.request).toBeUndefined();
  });
});
