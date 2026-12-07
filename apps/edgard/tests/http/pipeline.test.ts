import { localEmail } from '@edgar/access';
import { err, memberId, ok, type Authentication, type Problem } from '@edgar/core';
import { routes, type OutputOf, type RouteName } from '@edgar/contracts';
import { describe, expect, it } from 'bun:test';
import { createPipeline, type Handlers } from '../../src/http/pipeline';
import { createLimiter } from '../../src/http/rate';

const member = memberId.parse('0195f0a0-0000-7000-8000-000000000001');
const runId = '0195f0a0-0000-7000-8000-0000000000aa';
const accepting: Authentication = async () =>
  ok({ subject: 'subject-1', email: 'one@example.com' });
const refusing: Authentication = async () =>
  err({ code: 'error_test_signature', kind: 'unauthenticated', message: 'bad key 123', fix: 'x' });

const account: OutputOf<'account'> = {
  email: 'one@example.com',
  name: null,
  role: 'viewer',
  waitingOnYou: 0,
  running: 0,
  projects: [],
  screens: [],
};

/**
 * Builds a pipeline for one test and records what it logged.
 * @param options The handlers, the default role, the authentication and the request limit.
 * @returns The pipeline and its log lines.
 */
function setup(
  options: {
    readonly handlers?: Handlers;
    readonly role?: 'viewer' | 'operator' | 'admin';
    readonly authentication?: Authentication;
    readonly limit?: number;
    readonly memberLimit?: number;
    readonly failureLimit?: number;
    readonly local?: boolean;
  } = {},
) {
  const lines: { level: string; message: string; fields: unknown }[] = [];
  const refusals: Problem[] = [];
  const pipeline = createPipeline({
    access: {
      authentications: [options.authentication ?? accepting],
      members: async () =>
        ok({ id: member, roles: { workspace: options.role ?? 'viewer', projects: new Map() } }),
      refused: (refusal) => {
        refusals.push(refusal);
      },
    },
    handlers: options.handlers ?? { account: async () => ok(account) },
    limits: {
      failures: createLimiter({
        limit: options.failureLimit ?? 100,
        windowMs: 60_000,
        now: () => 0,
      }),
      member: createLimiter({
        limit: options.memberLimit ?? options.limit ?? 100,
        windowMs: 60_000,
        now: () => 0,
      }),
    },
    log: {
      log: (level, message, fields) => {
        lines.push({ level, message, fields });
      },
    },
    maxBodyBytes: 1024,
    ...(options.local === true ? { local: true } : {}),
  });
  return { pipeline, lines, refusals };
}

/**
 * Sends a request and reads its status and body.
 * @param pipeline The pipeline.
 * @param path The path and query.
 * @param init The request options.
 * @returns The status, the cache header and the JSON body.
 */
async function send(
  pipeline: (request: Request, address: string) => Promise<Response>,
  path: string,
  init: RequestInit = {},
) {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const request = new Request(`http://localhost${path}`, { ...init, headers });
  const response = await pipeline(request, '127.0.0.1');
  const body: unknown = await response.json();
  return { status: response.status, cache: response.headers.get('cache-control'), body };
}

describe('the API pipeline', () => {
  it('answers an accepted read with the outcome, never cached', async () => {
    const { pipeline } = setup();
    expect(await send(pipeline, '/v1/account')).toEqual({
      status: 200,
      cache: 'no-store',
      body: { ok: true, value: account },
    });
  });

  it('refuses an unknown route with not_found', async () => {
    const answer = await send(setup().pipeline, '/v1/nothing');
    expect(answer.status).toBe(404);
    expect(answer.body).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('refuses a failed sign-in with a generic body and logs the detail', async () => {
    const { pipeline, refusals } = setup({ authentication: refusing });
    const answer = await send(pipeline, '/v1/account');
    expect(answer.status).toBe(401);
    expect(answer.body).toMatchObject({ error: { code: 'not_authenticated' } });
    expect(JSON.stringify(answer.body)).not.toContain('123');
    expect(refusals.map((refusal) => refusal.code)).toEqual(['error_test_signature']);
  });

  it('refuses an admin route to a viewer before any handler runs', async () => {
    let ran = false;
    const { pipeline } = setup({
      handlers: {
        settings: async () => {
          ran = true;
          return err({ code: 'error_test_unused', kind: 'internal', message: 'm', fix: 'f' });
        },
      },
    });
    const answer = await send(pipeline, '/v1/settings');
    expect(answer.status).toBe(403);
    expect(answer.body).toMatchObject({ error: { code: 'not_permitted' } });
    expect(ran).toBe(false);
  });

  it('keeps the audit log, budgets, settings, invitations and member roles to admins, refusing a viewer and an operator before any handler runs', async () => {
    const adminOnly = [
      'audit',
      'usage',
      'settings',
      'settingsPreview',
      'settingsChange',
      'invitations',
      'invitationCreate',
      'invitationRevoke',
      'memberRole',
      'memberRemove',
      'memberChatLink',
    ] as const satisfies readonly RouteName[];
    const ran: string[] = [];
    const unused: Problem = { code: 'error_test_unused', kind: 'internal', message: 'm', fix: 'f' };
    const handlers: Handlers = Object.fromEntries(
      adminOnly.map((name) => [
        name,
        async () => {
          ran.push(name);
          return err(unused);
        },
      ]),
    );
    const statuses = async (role: 'viewer' | 'operator' | 'admin') => {
      const { pipeline } = setup({ role, handlers });
      const answers = [];
      for (const name of adminOnly) {
        const { method, path } = routes[name];
        const body = method === 'GET' ? {} : { body: '{}' };
        answers.push((await send(pipeline, path, { method, ...body })).status);
      }
      return answers;
    };
    const refused = adminOnly.map(() => 403);
    expect([await statuses('viewer'), await statuses('operator'), ran]).toEqual([
      refused,
      refused,
      [],
    ]);
    expect((await statuses('admin')).filter((status) => status === 403)).toEqual([]);
  });

  it('refuses a quiet chat link to a viewer and an operator before its handler runs', async () => {
    const ran: string[] = [];
    const handlers: Handlers = {
      memberChatLink: async (input) => {
        ran.push(input.email);
        return ok({ email: input.email, handle: 'charles' });
      },
    };
    const body = JSON.stringify({
      email: 'charles@example.com',
      chatEmail: 'charles@chat.example.com',
      quiet: true,
    });
    const answers = await Promise.all(
      (['viewer', 'operator', 'admin'] as const).map((role) =>
        send(setup({ role, handlers }).pipeline, '/v1/members/chat', { method: 'POST', body }),
      ),
    );
    expect([answers.map((answer) => answer.status), ran]).toEqual([
      [403, 403, 200],
      ['charles@example.com'],
    ]);
  });

  it('answers the integrations to an admin and refuses them to a viewer and an operator before any handler runs', async () => {
    const ran: string[] = [];
    const extensions: OutputOf<'extensions'> = {
      mounts: [],
      available: [],
      count: 0,
      nextCursor: null,
    };
    const handlers: Handlers = {
      extensions: async () => {
        ran.push('extensions');
        return ok(extensions);
      },
    };
    const answers = await Promise.all(
      (['viewer', 'operator', 'admin'] as const).map((role) =>
        send(setup({ role, handlers }).pipeline, '/v1/extensions'),
      ),
    );
    expect([answers.map((answer) => answer.status), answers[0]?.body, ran]).toMatchObject([
      [403, 403, 200],
      { error: { code: 'not_permitted' } },
      ['extensions'],
    ]);
  });

  it('answers a feeder, its items and the errors log feeders brought in to an admin and refuses them to a viewer and an operator before any handler runs', async () => {
    const ran: string[] = [];
    const handlers: Handlers = {
      feeder: async (input) => {
        ran.push('feeder');
        return ok({ mount: input.mountId, projects: [] });
      },
      feederItems: async () => {
        ran.push('feederItems');
        return ok({ items: [], count: 0 });
      },
      errors: async () => {
        ran.push('errors');
        return ok({ errors: [], count: 0, sources: [], projects: [] });
      },
    };
    const answers = await Promise.all(
      (['viewer', 'operator', 'admin'] as const).flatMap((role) =>
        ['/v1/feeders/uptimerobot', '/v1/feeders/uptimerobot/items', '/v1/errors'].map((path) =>
          send(setup({ role, handlers }).pipeline, path),
        ),
      ),
    );
    expect([answers.map((answer) => answer.status), answers[0]?.body, ran]).toMatchObject([
      [403, 403, 403, 403, 403, 403, 200, 200, 200],
      { error: { code: 'not_permitted' } },
      ['feeder', 'feederItems', 'errors'],
    ]);
  });

  it('refuses turning a feeder off or on and starting a card run to a viewer before any handler runs', async () => {
    const ran: string[] = [];
    const unused: Problem = { code: 'error_test_unused', kind: 'internal', message: 'm', fix: 'f' };
    const refuse = (name: string) => async () => {
      ran.push(name);
      return err(unused);
    };
    const { pipeline } = setup({
      handlers: {
        feedsPause: refuse('feedsPause'),
        feedsResume: refuse('feedsResume'),
        cardsRun: refuse('cardsRun'),
      },
    });
    const link = encodeURIComponent('https://tracker.example.com/acme/issue/ENG-412');
    const answers = [
      await send(pipeline, '/v1/projects/acme/feeds/linear/pauses', { method: 'POST', body: '{}' }),
      await send(pipeline, '/v1/projects/acme/feeds/linear/resumptions', {
        method: 'POST',
        body: '{}',
      }),
      await send(pipeline, `/v1/projects/acme/cards/${link}/runs`, { method: 'POST', body: '{}' }),
    ];
    expect(answers.map((answer) => answer.status)).toEqual([403, 403, 403]);
    for (const answer of answers)
      expect(answer.body).toMatchObject({ error: { code: 'not_permitted' } });
    expect(ran).toEqual([]);
  });

  it('refuses holding and releasing claims to a viewer before any handler runs', async () => {
    const ran: string[] = [];
    const unused: Problem = { code: 'error_test_unused', kind: 'internal', message: 'm', fix: 'f' };
    const refuse = (name: string) => async () => {
      ran.push(name);
      return err(unused);
    };
    const { pipeline } = setup({
      handlers: { claimsHold: refuse('claimsHold'), claimsRelease: refuse('claimsRelease') },
    });
    const answers = [
      await send(pipeline, '/v1/claims/holds', { method: 'POST', body: '{}' }),
      await send(pipeline, '/v1/claims/releases', { method: 'POST', body: '{}' }),
    ];
    expect([answers.map((answer) => [answer.status, answer.body]), ran]).toMatchObject([
      [
        [403, { error: { code: 'not_permitted' } }],
        [403, { error: { code: 'not_permitted' } }],
      ],
      [],
    ]);
  });

  it("refuses refreshing filed cards' text to a viewer and an operator before its handler runs", async () => {
    const ran: string[] = [];
    const handlers: Handlers = {
      cardsRetext: async () => {
        ran.push('cardsRetext');
        return ok({ dryRun: true, stopped: null, after: null, cards: [] });
      },
    };
    const body = JSON.stringify({ dryRun: true });
    const answers = await Promise.all(
      (['viewer', 'operator', 'admin'] as const).map((role) =>
        send(setup({ role, handlers }).pipeline, '/v1/cards/retexts', { method: 'POST', body }),
      ),
    );
    expect([answers.map((answer) => [answer.status, answer.body]), ran]).toMatchObject([
      [
        [403, { error: { code: 'not_permitted' } }],
        [403, { error: { code: 'not_permitted' } }],
        [200, { ok: true, value: { dryRun: true, stopped: null, after: null, cards: [] } }],
      ],
      ['cardsRetext'],
    ]);
  });

  it('answers the health counters to an admin and refuses them to a viewer before any handler runs', async () => {
    const ran: string[] = [];
    const counters: OutputOf<'health'> = {
      feeders: [],
      deadMessages: 0,
      failedWrites: 0,
      stranded: 0,
      parked: 0,
      claimsHeld: false,
      runsFreeGb: null,
    };
    const handlers = {
      health: async () => {
        ran.push('health');
        return ok(counters);
      },
    };
    const viewer = await send(setup({ handlers }).pipeline, '/v1/health');
    const admin = await send(setup({ role: 'admin', handlers }).pipeline, '/v1/health');
    expect([viewer.status, viewer.body, admin.status, admin.body, ran]).toMatchObject([
      403,
      { error: { code: 'not_permitted' } },
      200,
      { ok: true, value: counters },
      ['health'],
    ]);
  });

  it('answers usage to an admin and refuses it to a viewer and an operator before any handler runs', async () => {
    const ran: string[] = [];
    const usage: OutputOf<'usage'> = { rows: [], count: 0, totalCents: 0, nextCursor: null };
    const handlers = {
      usage: async () => {
        ran.push('usage');
        return ok(usage);
      },
    };
    const path = '/v1/usage?from=2026-01-01&to=2026-01-31';
    const viewer = await send(setup({ handlers }).pipeline, path);
    const operator = await send(setup({ role: 'operator', handlers }).pipeline, path);
    const admin = await send(setup({ role: 'admin', handlers }).pipeline, path);
    expect([
      viewer.status,
      operator.status,
      operator.body,
      admin.status,
      admin.body,
      ran,
    ]).toMatchObject([
      403,
      403,
      { error: { code: 'not_permitted' } },
      200,
      { ok: true, value: usage },
      ['usage'],
    ]);
  });

  it('answers the agents to an admin and refuses them to a viewer and an operator before any handler runs', async () => {
    const ran: string[] = [];
    const agents: OutputOf<'agentsList'> = { agents: [], nextCursor: null };
    const unknown: Problem = {
      code: 'error_agent_unknown',
      kind: 'not_found',
      message: 'No such agent.',
      fix: 'x',
    };
    const handlers = {
      agentsList: async () => {
        ran.push('agentsList');
        return ok(agents);
      },
      agentsGet: async () => {
        ran.push('agentsGet');
        return err(unknown);
      },
    };
    const answers = await Promise.all(
      (['viewer', 'operator', 'admin'] as const).flatMap((role) =>
        ['/v1/agents', '/v1/agent?name=reviewer'].map((path) =>
          send(setup({ role, handlers }).pipeline, path),
        ),
      ),
    );
    expect([answers.map((answer) => answer.status), answers[0]?.body, ran]).toMatchObject([
      [403, 403, 403, 403, 200, 404],
      { error: { code: 'not_permitted' } },
      ['agentsList', 'agentsGet'],
    ]);
  });

  it("hands an admin's card run its card link decoded from the path", async () => {
    const seen: unknown[] = [];
    const { pipeline } = setup({
      role: 'admin',
      handlers: {
        cardsRun: async (input) => {
          seen.push(input);
          return ok({ request: runId, runId: null, started: null });
        },
      },
    });
    const link = 'https://tracker.example.com/acme/issue/ENG-412';
    const path = `/v1/projects/acme/cards/${encodeURIComponent(link)}/runs`;
    const answer = await send(pipeline, path, { method: 'POST', body: '{"mount":"linear"}' });
    expect(answer.status).toBe(200);
    expect(seen).toEqual([{ projectId: 'acme', cardId: link, mount: 'linear' }]);
  });

  it('refuses input outside the strict schema with invalid_input naming the field', async () => {
    const answer = await send(setup().pipeline, '/v1/account?extra=1');
    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({ error: { code: 'invalid_input' } });
  });

  it('refuses a body over the cap and a body that is not a JSON object', async () => {
    const { pipeline } = setup();
    const post = (body: string) =>
      send(pipeline, `/v1/runs/${runId}/cancellations`, { method: 'POST', body });
    expect((await post('x'.repeat(2000))).status).toBe(400);
    expect((await post('[1]')).body).toMatchObject({ error: { code: 'invalid_input' } });
    expect((await post('{')).body).toMatchObject({ error: { code: 'invalid_input' } });
  });

  it('answers unavailable for a route this build does not serve', async () => {
    const answer = await send(setup().pipeline, '/v1/runs');
    expect(answer.status).toBe(503);
    expect(answer.body).toMatchObject({ error: { code: 'unavailable' } });
  });

  it('refuses the request past the rate limit', async () => {
    const { pipeline } = setup({ limit: 1 });
    await send(pipeline, '/v1/account');
    const answer = await send(pipeline, '/v1/account');
    expect(answer.status).toBe(429);
    expect(answer.body).toMatchObject({ error: { code: 'rate_limited' } });
  });

  it('maps a handler problem to its refusal, and a _stale code to stale', async () => {
    const stale = {
      code: 'error_run_stale',
      kind: 'conflict',
      message: 'moved',
      fix: 'reload',
    } as const;
    const missing = {
      code: 'error_run_missing',
      kind: 'not_found',
      message: 'gone',
      fix: 'list',
    } as const;
    const { pipeline } = setup({
      role: 'admin',
      handlers: { runsCancel: async () => err(stale), runsGet: async () => err(missing) },
    });
    const cancel = await send(pipeline, `/v1/runs/${runId}/cancellations`, {
      method: 'POST',
      body: JSON.stringify({ expectedVersion: 1 }),
    });
    expect(cancel.status).toBe(409);
    expect(cancel.body).toMatchObject({ error: { code: 'stale' } });
    const get = await send(pipeline, `/v1/runs/${runId}`);
    expect(get.status).toBe(404);
  });

  it('refuses a cross-site POST and a body that is not declared JSON, before any handler runs', async () => {
    let called = 0;
    const { pipeline } = setup({
      role: 'admin',
      handlers: {
        runsCancel: async () => {
          called += 1;
          return err({ code: 'error_run_stale', kind: 'conflict', message: 'm', fix: 'f' });
        },
      },
    });
    const path = `/v1/runs/${runId}/cancellations`;
    const body = JSON.stringify({ expectedVersion: 1 });
    const crossSite = await send(pipeline, path, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
    });
    expect(crossSite).toMatchObject({ status: 403, body: { error: { code: 'not_permitted' } } });
    const plain = await send(pipeline, path, {
      method: 'POST',
      body,
      headers: { 'content-type': 'text/plain' },
    });
    expect(plain).toMatchObject({ status: 400, body: { error: { code: 'invalid_input' } } });
    expect(called).toBe(0);
  });

  it('answers a database failure as a logged internal error, never with its operator text', async () => {
    const failure = {
      code: 'error_database_unreachable',
      kind: 'unavailable',
      message: 'The database refused the connection on db.internal:5432.',
      fix: 'Start it with docker compose up -d database.',
    } as const;
    const { pipeline, lines } = setup({ handlers: { account: async () => err(failure) } });
    const answer = await send(pipeline, '/v1/account');
    expect(answer.status).toBe(500);
    expect(JSON.stringify(answer.body)).not.toContain('db.internal');
    expect(JSON.stringify(answer.body)).not.toContain('docker');
    expect(lines.map((line) => `${line.level} ${line.message}`)).toContain(
      'error error_database_unreachable',
    );
  });

  it('limits each member on their own, so one busy member does not lock out the address', async () => {
    const { pipeline } = setup({ limit: 100, memberLimit: 1 });
    expect((await send(pipeline, '/v1/account')).status).toBe(200);
    const second = await send(pipeline, '/v1/account');
    expect(second).toMatchObject({ status: 429, body: { error: { code: 'rate_limited' } } });
  });

  it('charges signed-in requests to the member, never to the shared address', async () => {
    const { pipeline } = setup({ failureLimit: 1, memberLimit: 100 });
    const statuses = [];
    for (const _ of [1, 2, 3]) statuses.push((await send(pipeline, '/v1/account')).status);
    expect(statuses).toEqual([200, 200, 200]);
  });

  it('refuses an address past its failed sign-ins before trying the sign-in again', async () => {
    let tried = 0;
    const counting: Authentication = async (headers) => {
      tried += 1;
      return refusing(headers);
    };
    const { pipeline } = setup({ failureLimit: 1, authentication: counting });
    expect((await send(pipeline, '/v1/account')).status).toBe(401);
    expect((await send(pipeline, '/v1/account')).status).toBe(429);
    expect(tried).toBe(1);
  });

  it('answers the local socket as the local principal without any sign-in', async () => {
    const { pipeline } = setup({
      local: true,
      authentication: refusing,
      handlers: {
        account: async (_input, context) => ok({ ...account, email: context.scope.email }),
      },
    });
    const answer = await send(pipeline, '/v1/account');
    expect(answer).toMatchObject({ status: 200, body: { ok: true, value: { email: localEmail } } });
  });

  it('refuses the local principal an answer or an approval before any handler runs', async () => {
    let called = 0;
    const count = async () => {
      called += 1;
      return err({ code: 'error_test_unused', kind: 'internal', message: 'm', fix: 'f' } as const);
    };
    const { pipeline } = setup({
      local: true,
      handlers: { questionsAnswer: count, approvalsDecide: count },
    });
    const id = '0195f0a0-0000-7000-8000-0000000000bb';
    const paths = [`/v1/questions/${id}/answers`, `/v1/approvals/${id}/decisions`];
    const answers = await Promise.all(
      paths.map((path) => send(pipeline, path, { method: 'POST', body: '{}' })),
    );
    expect(answers.map((answer) => answer.status)).toEqual([403, 403]);
    expect(called).toBe(0);
  });

  it('hides an internal problem behind an error id the log holds', async () => {
    const broken = {
      code: 'error_database_corrupt_row',
      kind: 'internal',
      message: 'row 9',
      fix: 'x',
    } as const;
    const { pipeline, lines } = setup({ handlers: { account: async () => err(broken) } });
    const answer = await send(pipeline, '/v1/account');
    expect(answer.status).toBe(500);
    expect(JSON.stringify(answer.body)).not.toContain('row 9');
    const errorId = lines[0]?.fields;
    expect(answer.body).toMatchObject({ error: { code: 'unavailable' } });
    expect(errorId).toMatchObject({ route: 'account' });
  });

  it('logs a handler refusal by route and code, without its sentence', async () => {
    const refusal = {
      code: 'error_run_not_found',
      kind: 'not_found',
      message: 'Run for one@example.com is not here.',
      fix: 'x',
    } as const;
    const { pipeline, lines } = setup({ handlers: { account: async () => err(refusal) } });
    const answer = await send(pipeline, '/v1/account');
    expect(answer.status).toBe(404);
    expect(lines).toEqual([
      {
        level: 'info',
        message: 'refused',
        fields: { route: 'account', code: 'error_run_not_found' },
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain('one@example.com');
  });

  it('refuses to send a value outside the output schema', async () => {
    const leaky = { ...account, token: 'secret-value' };
    const { pipeline, lines } = setup({ handlers: { account: async () => ok(leaky) } });
    const answer = await send(pipeline, '/v1/account');
    expect(answer.status).toBe(500);
    expect(JSON.stringify(answer.body)).not.toContain('secret-value');
    expect(lines.map((line) => line.message)).toEqual(['error_output_contract']);
  });
});
