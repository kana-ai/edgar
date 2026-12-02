import { afterAll, describe, expect, test } from 'bun:test';
import {
  err,
  ok,
  problem,
  type Problem,
  type ProviderError,
  type Result,
  type SessionId,
} from '@edgar/core';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startGuard } from '../../src/admission/server';
import { errors } from '../../src/error';
import type { RuntimeAdapter, RuntimeHost } from '../../src/port/adapter';
import type {
  Runtime,
  RuntimeEvent,
  SessionHandle,
  SessionSpec,
  TurnInput,
} from '../../src/port/types';

/** A host whose processes never launch, for runtimes that need none of it. */
export const fakeHost: RuntimeHost = {
  processes: () => ({
    launch: () => {
      throw new Error('the fake host runs no process');
    },
    stop: () => Promise.resolve(),
  }),
  spawn: () =>
    err(
      problem(errors, 'error_sandbox_invalid', {
        reason: 'the fake host runs no process',
        field: 'command',
      }),
    ),
  guardCommand: (socket) => ['edgar', 'guard', '--socket', socket],
  toolsCommand: (socket) => ['edgar', 'tools', '--socket', socket],
  binaryVersion: () => Promise.resolve(ok('0.0.0')),
  proxyBaseUrl: (provider) => `http://127.0.0.1:7001${provider.base}`,
};

/**
 * Builds a defined runtime on a host, failing the test when it cannot be built.
 * @param adapter The defined runtime.
 * @param host The host.
 * @returns The runtime.
 */
export function createdOn(adapter: RuntimeAdapter, host: RuntimeHost): Runtime {
  const created: Result<Runtime, Problem> = adapter.create(host);
  return created.ok ? created.value : failed(created.error);
}

/** What the suite needs from one runtime under test. */
export interface ConformanceSubject {
  readonly runtime: Runtime;
  readonly spec: (guardSocket: string) => SessionSpec;
  readonly input: TurnInput;
  readonly killed: () => readonly SessionId[];
}

/**
 * Reads every event of a turn.
 * @param events The turn.
 * @param afterFirst Runs once the first event arrived.
 * @returns The events in order.
 */
async function collect(
  events: AsyncIterable<RuntimeEvent>,
  afterFirst: () => void = () => undefined,
): Promise<RuntimeEvent[]> {
  const seen: RuntimeEvent[] = [];
  for await (const event of events) {
    seen.push(event);
    afterFirst();
  }
  return seen;
}

/**
 * Turns a failed start into a test failure.
 * @param result The start result.
 * @returns The session handle.
 */
function started(result: Result<SessionHandle, ProviderError>): SessionHandle {
  return result.ok ? result.value : failed(result.error);
}

/**
 * Fails the test with a cause.
 * @param cause Why.
 * @returns Never.
 */
function failed(cause: unknown): never {
  throw new Error('the runtime did not start', { cause });
}

/**
 * Lists the terminal events of a turn.
 * @param events The turn's events.
 * @returns Each `turn.ended` with its position.
 */
function terminals(
  events: readonly RuntimeEvent[],
): readonly { readonly index: number; readonly event: RuntimeEvent }[] {
  return events
    .map((event, index) => ({ index, event }))
    .filter((entry) => entry.event.type === 'turn.ended');
}

/**
 * Runs the conformance suite every runtime and its fake must pass.
 * @param name The runtime's name in the report.
 * @param subject Builds a fresh subject.
 * @returns Nothing; it registers the tests.
 */
export function conformance(name: string, subject: () => ConformanceSubject): void {
  const socket = join(tmpdir(), `ec-${crypto.randomUUID().slice(0, 8)}.sock`);
  const guard = startGuard({
    socket,
    policy: { version: 1, rules: [] },
    ask: () => Promise.resolve({ decision: 'deny', clearedBy: 'reviewer' }),
    record: () => undefined,
    askTimeoutMilliseconds: 100,
  });
  afterAll(async () => {
    await (guard.ok ? guard.value[Symbol.asyncDispose]() : Promise.resolve());
  });

  describe(`${name} conformance`, () => {
    test('a turn yields exactly one terminal event, last', async () => {
      const tested = subject();
      await using session = started(
        await tested.runtime.start(tested.spec(socket), AbortSignal.timeout(5_000)),
      );
      const events = await collect(session.turn(tested.input, AbortSignal.timeout(5_000)));
      expect(terminals(events).map((entry) => entry.index)).toEqual([events.length - 1]);
    });

    test('start without a guard returns guard_unreachable', async () => {
      const tested = subject();
      const missing = join(tmpdir(), `ec-${crypto.randomUUID().slice(0, 8)}.sock`);
      expect(
        await tested.runtime.start(tested.spec(missing), AbortSignal.timeout(5_000)),
      ).toMatchObject({
        ok: false,
        error: { code: 'error_guard_unreachable', progress: 'not_sent' },
      });
    });

    test('an abort before the turn ends it cancelled', async () => {
      const tested = subject();
      await using session = started(
        await tested.runtime.start(tested.spec(socket), AbortSignal.timeout(5_000)),
      );
      const events = await collect(session.turn(tested.input, AbortSignal.abort()));
      expect(terminals(events).map((entry) => entry.event)).toEqual([
        { type: 'turn.ended', outcome: 'cancelled' },
      ]);
    });

    test('an abort during the turn ends it cancelled, once', async () => {
      const tested = subject();
      const controller = new AbortController();
      await using session = started(
        await tested.runtime.start(tested.spec(socket), AbortSignal.timeout(5_000)),
      );
      const events = await collect(session.turn(tested.input, controller.signal), () => {
        controller.abort();
      });
      expect(terminals(events).map((entry) => entry.event)).toEqual([
        { type: 'turn.ended', outcome: 'cancelled' },
      ]);
      expect(events.at(-1)).toEqual({ type: 'turn.ended', outcome: 'cancelled' });
    });

    test('disposal kills the process group', async () => {
      const tested = subject();
      const spec = tested.spec(socket);
      const session = started(await tested.runtime.start(spec, AbortSignal.timeout(5_000)));
      await session[Symbol.asyncDispose]();
      expect(tested.killed()).toEqual([spec.sessionId]);
    });
  });
}
