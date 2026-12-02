import { describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import { edgarRuntime } from '../../src/edgar/loop';
import {
  defineRuntime,
  mountedProviders,
  runtimeOf,
  type RuntimeAdapter,
} from '../../src/port/adapter';
import { testProvider } from '../fixtures/provider';
import { createdOn, fakeHost } from './conformance';

const adapter: RuntimeAdapter = {
  name: 'codex',
  capabilities: { resume: false, preToolHook: false, osSandboxOnly: true },
  create: () =>
    ok({
      name: 'codex',
      capabilities: adapter.capabilities,
      start: () => new Promise(() => undefined),
    }),
};

describe('defineRuntime', () => {
  test('returns a frozen copy that runtimeOf reads back', () => {
    const defined = defineRuntime(adapter);
    expect([
      defined === adapter,
      Object.isFrozen(defined),
      Object.isFrozen(defined.capabilities),
      runtimeOf(defined),
    ]).toEqual([false, true, true, { ok: true, value: defined }]);
  });

  test('keeps the binary the runtime runs, so the doctor can probe it', () => {
    expect([
      defineRuntime({ ...adapter, binary: 'codex' }).binary,
      defineRuntime(adapter).binary,
    ]).toEqual(['codex', undefined]);
  });

  test('keeps the oldest version the runtime supports, so the doctor can compare it', () => {
    expect([
      defineRuntime({ ...adapter, minimumVersion: '0.172.0' }).minimumVersion,
      defineRuntime(adapter).minimumVersion,
    ]).toEqual(['0.172.0', undefined]);
  });

  test('keeps a frozen copy of the fixed variables its sessions get, none when it names none', () => {
    const environment = { AGENT_HOME: '/var/tmp' };
    const defined = defineRuntime({ ...adapter, environment });
    expect([
      defined.environment,
      defined.environment === environment,
      Object.isFrozen(defined.environment),
      defineRuntime(adapter).environment,
    ]).toEqual([{ AGENT_HOME: '/var/tmp' }, false, true, {}]);
  });

  test.each([
    ['the plain object it was given', adapter],
    ['a look-alike copy', { ...defineRuntime(adapter) }],
    ['an empty object', {}],
    ['nothing', undefined],
  ] as const)('refuses %s with the fix to wrap it in defineRuntime', (_name, slot) => {
    expect(runtimeOf(slot)).toMatchObject({
      ok: false,
      error: { code: 'error_runtime_not_defined' },
    });
  });

  test('defines the built-in edgar loop, which needs nothing from the host', () => {
    const edgar = edgarRuntime({
      model: () => new Promise(() => undefined),
      tools: () => [],
      limits: { toolCalls: 1, events: 10, bytes: 1_000, stallMilliseconds: 1_000 },
      askTimeoutMilliseconds: 1_000,
    });
    const runtime = createdOn(edgar, fakeHost);
    expect([
      runtimeOf(edgar).ok,
      edgar.name,
      edgar.capabilities.resume,
      runtime.name,
      runtime.capabilities,
    ]).toEqual([true, 'edgar', false, 'edgar', edgar.capabilities]);
  });
});

describe('mountedProviders', () => {
  test('lists the providers of the mounted runtimes once each, in mount order, and skips a mount without a runtime', () => {
    const first = testProvider('first');
    const second = testProvider('second');
    const mounts = [
      { runtime: defineRuntime({ ...adapter, providers: [first] }) },
      { runtime: undefined },
      {},
      {
        runtime: defineRuntime({
          ...adapter,
          name: 'other',
          providers: [second, testProvider('first')],
        }),
      },
    ];
    const listed = mountedProviders(mounts);
    expect(listed.map((provider) => provider.id)).toEqual(['first', 'second']);
    expect(listed[0]).toBe(first);
  });
});
