import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
  defineConfig,
  defineExtension,
  isEdgarConfiguration,
  isExtensionMount,
  capabilityProblems,
  ok,
  type LogSource,
} from '../../src/index';

const demo = defineExtension({
  name: 'demo',
  version: '1.0.0',
  options: z.strictObject({ teams: z.array(z.string()).optional() }).default({}),
  environment: z.object({ DEMO_KEY: z.string().min(1) }),
});

describe('defineExtension', () => {
  test('mounts under its name, or under the id given, frozen', () => {
    expect(demo().mountId).toBe('demo');
    expect(demo({}, { id: 'second' }).mountId).toBe('second');
    expect(Object.isFrozen(demo())).toBe(true);
    expect(demo.definition.name).toBe('demo');
  });

  test('keeps the title people see, trimmed, and leaves it out when none is given', () => {
    const titled = defineExtension({ ...demo.definition, title: ' Demo Feed ' });
    expect(titled.definition.title).toBe('Demo Feed');
    expect(Object.keys(demo.definition)).not.toContain('title');
  });

  test('keeps what a project may set, and leaves it out when none is given', () => {
    const project = z.strictObject({ folder: z.string() });
    const settable = defineExtension({ ...demo.definition, project });
    expect(settable().definition.project).toBe(project);
    expect(Object.keys(demo.definition)).not.toContain('project');
  });

  test('brands only the mounts it made, never a copy', () => {
    const mount = demo();
    expect(isExtensionMount(mount)).toBe(true);
    expect(isExtensionMount({ ...mount })).toBe(false);
  });
});

const built = { count: 0 };

const signedIn = defineExtension({
  name: 'signed-in',
  version: '1.0.0',
  options: z.strictObject({ greeting: z.string().default('hello') }).default({ greeting: 'hello' }),
  environment: z.object({ SIGNED_IN_EMAIL: z.email() }),
  authentication: (context) => {
    built.count += 1;
    return async () => ({
      ok: true,
      value: { subject: context.options.greeting, email: context.environment.SIGNED_IN_EMAIL },
    });
  },
});

const context = {
  environment: { SIGNED_IN_EMAIL: 'one@example.com', OTHER: 'ignored' },
  fetch: async () => new Response(null),
};

describe('an extension capability', () => {
  test('is built from the checked options and variables of its mount', async () => {
    const authentication = signedIn({ greeting: 'hi' }).authentication?.(context);
    expect(authentication?.ok && (await authentication.value(new Headers()))).toEqual({
      ok: true,
      value: { subject: 'hi', email: 'one@example.com' },
    });
  });

  test('is built once per mount and context', () => {
    const mount = signedIn();
    const before = built.count;
    const first = mount.authentication?.(context);
    const second = mount.authentication?.(context);
    expect({ same: first === second, builds: built.count - before }).toEqual({
      same: true,
      builds: 1,
    });
  });

  test('returns a value, never a throw, when a variable does not parse', () => {
    const environment = { SIGNED_IN_EMAIL: 'not an email' };
    expect(signedIn().authentication?.({ environment, fetch: context.fetch })).toMatchObject({
      ok: false,
      error: { code: 'error_extension_setup_invalid' },
    });
  });

  test('is absent from a mount whose extension declares none, and from its definition', () => {
    expect(demo().authentication).toBeUndefined();
    expect(demo().runtime).toBeUndefined();
    expect(Object.keys(signedIn.definition).toSorted()).toEqual([
      'environment',
      'name',
      'options',
      'version',
    ]);
  });
});

describe('a mount with an environment map', () => {
  test('reads each mapped variable under its new name', async () => {
    const mount = signedIn({}, { id: 'second', environment: { SIGNED_IN_EMAIL: 'SECOND_EMAIL' } });
    const environment = { SIGNED_IN_EMAIL: 'one@example.com', SECOND_EMAIL: 'two@example.com' };
    const authentication = mount.authentication?.({ environment, fetch: context.fetch });
    expect(authentication?.ok && (await authentication.value(new Headers()))).toEqual({
      ok: true,
      value: { subject: 'hello', email: 'two@example.com' },
    });
  });

  test('names the mapped variable when it does not parse', () => {
    const mount = signedIn({}, { environment: { SIGNED_IN_EMAIL: 'SECOND_EMAIL' } });
    const environment = { SIGNED_IN_EMAIL: 'one@example.com' };
    const built = mount.authentication?.({ environment, fetch: context.fetch });
    expect(built).toMatchObject({ ok: false, error: { code: 'error_extension_setup_invalid' } });
    expect(built?.ok === false && built.error.message).toContain('SECOND_EMAIL');
  });

  test('refuses a key the schema does not have, and a name that is not upper snake case', () => {
    const environment = { SIGNED_IN_EMAIL: 'one@example.com', lower: 'two@example.com' };
    const maps = [{ OTHER: 'SECOND_EMAIL' }, { SIGNED_IN_EMAIL: 'lower' }];
    const codes = maps.map((map) => {
      const built = signedIn({}, { environment: map }).authentication?.({
        environment,
        fetch: context.fetch,
      });
      return built?.ok === false && built.error.code;
    });
    expect(codes).toEqual(['error_extension_setup_invalid', 'error_extension_setup_invalid']);
  });

  test('keeps a frozen copy of the map on the mount', () => {
    const map = { DEMO_KEY: 'TWO_KEY' };
    const mount = demo({}, { environment: map });
    expect(mount.environment).toEqual({ DEMO_KEY: 'TWO_KEY' });
    expect(Object.isFrozen(mount.environment)).toBe(true);
    expect(demo().environment).toEqual({});
  });
});

describe('a variable set to an empty value', () => {
  const tokened = defineExtension({
    ...demo.definition,
    name: 'tokened',
    environment: z.object({
      DEMO_KEY: z.string().min(1),
      DEMO_APP_TOKEN: z
        .string()
        .regex(/^xapp-/)
        .optional(),
    }),
    logs: () => ({
      read: async () => ok({ entries: [], cursor: null, gaps: [], bytes: 0, complete: true }),
    }),
  });
  const fetch = async (): Promise<Response> => new Response(null);

  test('parses as absent when the variable is optional', () => {
    const environment = { DEMO_KEY: 'k', DEMO_APP_TOKEN: '' };
    expect(tokened().logs?.({ environment, fetch })).toMatchObject({ ok: true });
  });

  test('is missing when the variable is required', () => {
    const environment = { DEMO_KEY: '', DEMO_APP_TOKEN: 'xapp-1' };
    expect(tokened().logs?.({ environment, fetch })).toMatchObject({
      ok: false,
      error: { code: 'error_extension_setup_invalid' },
    });
  });
});

describe('a runtime slot', () => {
  test('hands the declared adapter object to the mount as it is, so its definer can recognise it', () => {
    const adapter = Object.freeze({ name: 'fake' });
    const runner = defineExtension({ ...demo.definition, name: 'runner', runtime: adapter });
    expect(runner().runtime).toBe(adapter);
    expect(Object.keys(runner.definition)).not.toContain('runtime');
  });
});

describe('a logs slot', () => {
  test('builds the log source once per host context and checks it against its port', async () => {
    const source = {
      read: async () => ok({ entries: [], cursor: null, gaps: [], bytes: 0, complete: true }),
    };
    const watcher = defineExtension({ ...demo.definition, name: 'watcher', logs: () => source });
    const context = { environment: { DEMO_KEY: 'k' }, fetch: async () => new Response(null) };
    const built = watcher().logs?.(context);
    expect(built).toEqual({ ok: true, value: source });
    expect(capabilityProblems(watcher(), context)).toEqual([]);
    const hollow = defineExtension({
      ...demo.definition,
      name: 'hollow',
      logs: () => new Proxy<LogSource>(source, { get: () => undefined }),
    });
    expect(capabilityProblems(hollow(), context).map((found) => found.code)).toEqual([
      'error_capability_invalid',
    ]);
  });
});

describe('defineConfig', () => {
  test('brands the configuration it made, never a plain object', () => {
    const configuration = defineConfig({ extensions: [demo()] });
    expect(isEdgarConfiguration(configuration)).toBe(true);
    expect(isEdgarConfiguration({ extensions: [] })).toBe(false);
    expect(Object.isFrozen(configuration.extensions)).toBe(true);
  });
});
