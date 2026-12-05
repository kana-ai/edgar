import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
  FetchRefused,
  defineExtension,
  feedPosition,
  memorySecrets,
  ok,
  type CapabilityContext,
  type ExtensionState,
  type Fetcher,
  type LogFields,
  type LogSource,
} from '../../src/index';

const seen: { context: CapabilityContext<unknown, unknown> | undefined } = { context: undefined };

const reader = defineExtension({
  name: 'reader',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  hosts: ['api.example.com'],
  feeder: (context) => {
    seen.context = context;
    return { poll: async () => ok({ items: [], next: feedPosition.parse('end'), complete: true }) };
  },
});

const keys = {
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  authentication: (context: CapabilityContext<unknown, unknown>) => async () => {
    await context.fetch('https://keys.example.org/keys', {});
    return ok({ subject: 'one', email: 'one@example.com' });
  },
};

const answer: Fetcher = async () => new Response(null, { status: 204 });

/**
 * Builds the context a reader mount's feeder got.
 * @param mountId The mount id.
 * @param extra What else the host gives.
 * @returns The capability context.
 */
function contextOf(
  mountId: string,
  extra: {
    readonly state?: (mountId: string) => ExtensionState;
    readonly log?: CapabilityContext<unknown, unknown>['log'];
    readonly failures?: (mountId: string) => LogSource;
    readonly secrets?: ReturnType<typeof memorySecrets>;
    readonly projects?: CapabilityContext<unknown, unknown>['projects'];
  },
): CapabilityContext<unknown, unknown> {
  seen.context = undefined;
  reader({}, { id: mountId }).feeder?.({ environment: {}, fetch: answer, ...extra });
  if (seen.context === undefined) throw new Error('the feeder was built');
  return seen.context;
}

/**
 * Tells how a fetch ended.
 * @param attempt The fetch.
 * @returns 'answered', or the tag of the refusal.
 */
async function outcome(attempt: Promise<unknown>): Promise<string> {
  return attempt.then(
    () => 'answered',
    (thrown: unknown) => (thrown instanceof FetchRefused ? thrown._tag : 'another error'),
  );
}

describe('the capability context', () => {
  test('names the mount and gives it the state the host keys by mount id', async () => {
    const keyed: string[] = [];
    const state: ExtensionState = {
      read: async () => ok({ value: 'stored', version: 3 }),
      write: async () => ok({ version: 4 }),
    };
    const context = contextOf('reader-two', {
      state: (mountId) => {
        keyed.push(mountId);
        return state;
      },
    });
    expect({ mountId: context.mountId, keyed }).toEqual({
      mountId: 'reader-two',
      keyed: ['reader-two'],
    });
    expect(await context.state.read('cursor')).toEqual({
      ok: true,
      value: { value: 'stored', version: 3 },
    });
  });

  test('answers every state call with a problem when the host has no store', async () => {
    const context = contextOf('reader', {});
    expect(await context.state.write('cursor', 1, null)).toMatchObject({
      ok: false,
      error: { code: 'error_extension_state_unavailable', kind: 'unavailable' },
    });
  });

  test('gives the failure source the host keys by mount id, and refuses every read when there is none', async () => {
    const keyed: string[] = [];
    const empty = { entries: [], cursor: null, gaps: [], bytes: 0, complete: true };
    const source: LogSource = { read: async () => ok(empty) };
    const query = { limit: 1, maxBytes: 1, signal: new AbortController().signal };
    const given = contextOf('self', {
      failures: (mountId) => {
        keyed.push(mountId);
        return source;
      },
    });
    expect(await given.failures.read(query)).toEqual(ok(empty));
    expect(keyed).toEqual(['self']);
    expect(await contextOf('reader', {}).failures.read(query)).toMatchObject({
      ok: false,
      error: {
        code: 'error_extension_failures_unavailable',
        retry: 'permanent',
        progress: 'not_sent',
      },
    });
  });

  test('reads secrets from the host store, and from the host environment when there is none', async () => {
    const signal = new AbortController().signal;
    const given = contextOf('reader', { secrets: memorySecrets({ ACME_TOKEN: 'saved' }) });
    seen.context = undefined;
    reader({}, { id: 'bare' }).feeder?.({
      environment: { EDGAR_SECRET_ACME_TOKEN: 'set' },
      fetch: answer,
    });
    const bare = seen.context;
    const read = async (context: CapabilityContext<unknown, unknown> | undefined) => {
      const found = await context?.secrets.read('ACME_TOKEN', signal);
      return [context?.secrets.provider, found?.ok === true ? found.value.reveal() : undefined];
    };
    expect([await read(given), await read(bare)]).toEqual([
      ['memory', 'saved'],
      ['environment', 'set'],
    ]);
  });

  test("gives the workspace's project repositories the host names, and none when it names none", () => {
    const projects = [{ project: 'api', repository: 'octo/api', forge: undefined }];
    expect(contextOf('reader', { projects }).projects).toEqual(projects);
    expect(contextOf('reader', {}).projects).toEqual([]);
  });

  test('writes log lines through the host logger, and drops them when there is none', () => {
    const lines: [string, LogFields | undefined][] = [];
    const record = (message: string, fields?: LogFields) => void lines.push([message, fields]);
    contextOf('reader', { log: { info: record, warn: record, error: record } }).log.warn('slow', {
      ms: 9,
    });
    contextOf('reader', {}).log.error('dropped');
    expect(lines).toEqual([['slow', { ms: 9 }]]);
  });

  test('fetches only the declared https hosts', async () => {
    const context = contextOf('reader', {});
    expect(await outcome(context.fetch('https://api.example.com/items', {}))).toBe('answered');
    expect(await outcome(context.fetch('https://elsewhere.example.com/', {}))).toBe(
      'fetch_refused',
    );
  });

  test.each([
    [defineExtension({ ...keys, name: 'open' }), 'answered'],
    [defineExtension({ ...keys, name: 'allowed', hosts: ['keys.example.org'] }), 'answered'],
    [defineExtension({ ...keys, name: 'guarded', hosts: ['other.example.com'] }), 'fetch_refused'],
  ])(
    'guards an authentication only once its extension declares hosts',
    async (extension, ended) => {
      const built = extension().authentication?.({ environment: {}, fetch: answer });
      expect(built?.ok ? await outcome(built.value(new Headers())) : 'not built').toBe(ended);
    },
  );
});
