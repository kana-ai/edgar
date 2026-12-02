import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
  defineExtension,
  err,
  ok,
  problem,
  type MountContext,
  type RouteRequest,
} from '../../src/index';
import { errors } from '../../src/error';

const board = defineExtension({
  name: 'board',
  version: '1.0.0',
  options: z.strictObject({ prefix: z.string().max(10).default('#') }).default({ prefix: '#' }),
  environment: z.object({}),
  tools: [
    {
      name: 'find_card',
      description: 'Finds a card by number.',
      reads: true,
      input: z.strictObject({ number: z.int().min(1), list: z.string().default('open') }),
      run: async (input: { readonly number: number }, context, call) =>
        call.signal.aborted
          ? ok('stopped')
          : ok(`${context.mountId}:${context.options.prefix}${input.number}`),
    },
  ],
  routes: [
    {
      method: 'GET',
      path: '/cards/:cardId',
      role: 'viewer',
      input: z.strictObject({ cardId: z.string().max(10) }),
      output: z.strictObject({ title: z.string().max(50) }),
      handle: async (input: { readonly cardId: string }, _context, request) => {
        if (input.cardId === 'gone')
          return err(problem(errors, 'error_extension_state_unavailable', { mount: 'board' }));
        if (input.cardId === 'me') return ok({ title: `card of ${request.caller.name}` });
        return ok(input.cardId === 'bad' ? { title: 7 } : { title: `card ${input.cardId}` });
      },
    },
  ],
  skills: [{ name: 'triage', path: 'skills/triage' }],
  screens: [{ id: 'cards', label: 'Cards', icon: 'Task01Icon', role: 'operator' }],
});

const context: MountContext = { environment: {}, fetch: async () => new Response(null) };

const refused = problem(errors, 'error_extension_state_unavailable', { mount: 'board' });

/** A request from an Admin named Ada whose ports all refuse, since these routes never call them. */
const request: RouteRequest = {
  caller: { memberId: 'm1', name: 'Ada', role: 'admin' },
  call: async () => err(refused),
  write: async () => err(refused),
  writing: async () => err(refused),
  share: async () => err(refused),
  unshare: async () => err(refused),
};

/**
 * Builds the mounted tools and routes of a board mount.
 * @param id The mount id.
 * @returns The first tool and the first route.
 */
function mounted(id: string) {
  const mount = board({}, { id });
  const tools = mount.tools?.(context);
  const routes = mount.routes?.(context);
  const tool = tools?.ok ? tools.value[0] : undefined;
  const route = routes?.ok ? routes.value[0] : undefined;
  if (tool === undefined || route === undefined) throw new Error('board mounts a tool and a route');
  return { mount, tool, route };
}

describe('a mounted tool', () => {
  test('has the JSON schema of its input, in which a field with a default may be left out', () => {
    expect(mounted('board').tool.inputSchema).toMatchObject({
      type: 'object',
      properties: { number: { type: 'integer' }, list: { type: 'string' } },
      required: ['number'],
    });
  });

  test('is namespaced by its mount and runs with its context and parsed input', async () => {
    const { tool } = mounted('board-two');
    expect(tool.name).toBe('board-two__find_card');
    expect(await tool.run({ number: 12 }, { signal: new AbortController().signal })).toEqual({
      ok: true,
      value: 'board-two:#12',
    });
  });

  test("is handed its call's signal", async () => {
    const { tool } = mounted('board');
    expect(await tool.run({ number: 12 }, { signal: AbortSignal.abort() })).toEqual({
      ok: true,
      value: 'stopped',
    });
  });

  test('refuses input that does not parse, without running', async () => {
    const { tool } = mounted('board');
    expect(await tool.run({ number: 0 }, { signal: new AbortController().signal })).toMatchObject({
      ok: false,
      error: { code: 'error_tool_input_invalid' },
    });
  });
});

describe('a mounted route', () => {
  test('answers its parsed output', async () => {
    const { route } = mounted('board');
    expect(await route.handle({ cardId: 'a1' }, request)).toEqual({
      ok: true,
      value: { title: 'card a1' },
    });
  });

  test('hands the handler its caller', async () => {
    const { route } = mounted('board');
    expect(await route.handle({ cardId: 'me' }, request)).toEqual({
      ok: true,
      value: { title: 'card of Ada' },
    });
  });

  test.each([
    [{ cardId: 'a1', extra: true }, 'error_route_input_invalid'],
    [{ cardId: 'bad' }, 'error_route_output_invalid'],
    [{ cardId: 'gone' }, 'error_extension_state_unavailable'],
  ])('refuses %o with %s', async (input, code) => {
    const { route } = mounted('board');
    expect(await route.handle(input, request)).toMatchObject({ ok: false, error: { code } });
  });
});

describe('static capabilities', () => {
  test('expose skills and screens frozen on the mount, and stay out of the definition', () => {
    const { mount } = mounted('board');
    expect(mount.screens).toEqual([
      { id: 'cards', label: 'Cards', icon: 'Task01Icon', role: 'operator' },
    ]);
    expect(mount.skills).toEqual([{ name: 'triage', path: 'skills/triage' }]);
    expect(Object.isFrozen(mount.screens)).toBe(true);
    expect(Object.keys(board.definition).toSorted()).toEqual([
      'environment',
      'name',
      'options',
      'version',
    ]);
  });
});
