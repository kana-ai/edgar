import { describe, expect, test } from 'bun:test';
import { callKey, ok } from '@edgar/core';
import { z } from 'zod';
import { defaultRetryPolicy } from '../../src/budget/budget';
import { defineRemoteStep } from '../../src/steps/define';
import { boundedCallOf, callLimit } from '../../src/steps/remote';
import { callCapSeconds } from '../../src/store/leases';

const key = callKey.parse('key');

const base = {
  stage: 0,
  retry: defaultRetryPolicy,
  input: z.unknown(),
  output: z.string(),
  target: () => 'target',
  call: async () => ok('done'),
};

describe('callLimit', () => {
  test('keeps a short call well inside the lease, and never past what is left of it', () => {
    expect(callLimit(60_000, undefined)).toBe(callCapSeconds * 1000);
    expect(callLimit(4_000, undefined)).toBe(4_000);
  });

  test('lets a step that declares its own limit run past the short call cap, under the renewed lease', () => {
    expect(callLimit(20_000, 3600)).toBe(3_600_000);
  });
});

describe('boundedCallOf', () => {
  test('a lookup step that declares a limit runs under it, and waits for an earlier call under its key', () => {
    const push = defineRemoteStep({
      ...base,
      kind: 'remote',
      name: 'push',
      delivery: 'lookup',
      runSeconds: 600,
      lookup: async () => ok('absent'),
    });
    expect(boundedCallOf(push, key)).toEqual({
      step: 'push',
      key,
      runSeconds: 600,
      afterEarlier: true,
    });
  });

  test('an idempotent step that declares a limit runs under it and sends again at once, and a step that declares none gets a short call', () => {
    const checks = defineRemoteStep({
      ...base,
      kind: 'remote',
      name: 'checks',
      delivery: 'idempotent',
      runSeconds: 3600,
    });
    const short = defineRemoteStep({
      ...base,
      kind: 'remote',
      name: 'short',
      delivery: 'lookup',
      lookup: async () => ok('absent'),
    });
    expect([boundedCallOf(checks, key), boundedCallOf(short, key).runSeconds]).toEqual([
      { step: 'checks', key, runSeconds: 3600, afterEarlier: false },
      undefined,
    ]);
  });
});
