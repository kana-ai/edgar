import type { CheckRun } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { decideCi, type CiInput } from '../../src/verdicts/ci';

/**
 * Builds a check run.
 * @param id The check run id.
 * @param name The check name.
 * @param verdict The verdict.
 * @returns The check run.
 */
function check(id: string, name: string, verdict: CheckRun['verdict']): CheckRun {
  return { id, name, verdict };
}

const input: CiInput = {
  head: [check('1', 'build', 'passed'), check('2', 'test', 'passed')],
  base: undefined,
  reruns: new Map(),
  maxReruns: 3,
  ci: 'expected',
  verify: 'passed',
};

describe('decideCi', () => {
  test('ready on the forge when every check passed', () => {
    expect(decideCi(input).action).toEqual({
      kind: 'ready',
      basis: 'forge',
      flaky: [],
      baseFailing: [],
    });
  });

  test('waits while a check is pending, and while the expected checks have not appeared', () => {
    expect(decideCi({ ...input, head: [check('1', 'build', 'pending')] }).action).toEqual({
      kind: 'wait',
    });
    expect(decideCi({ ...input, head: [] }).action).toEqual({ kind: 'wait' });
  });

  test('reruns a failed check by id while it has reruns left', () => {
    const head = [check('1', 'build', 'passed'), check('2', 'test', 'failed')];
    const decided = decideCi({ ...input, head, reruns: new Map([['test', 1]]) });
    expect(decided.action).toEqual({ kind: 'rerun', checks: ['2'] });
    expect(decided.classes.map((entry) => entry.kind)).toEqual(['passed', 'retry']);
  });

  test('a check that failed then passed on rerun is flaky and does not block', () => {
    const decided = decideCi({ ...input, reruns: new Map([['test', 1]]) });
    expect(decided.classes.map((entry) => entry.kind)).toEqual(['passed', 'flaky']);
    expect(decided.action).toEqual({
      kind: 'ready',
      basis: 'forge',
      flaky: ['test'],
      baseFailing: [],
    });
  });

  test('after the last rerun a failure is real and stops', () => {
    const failing = check('2', 'test', 'failed');
    const decided = decideCi({ ...input, head: [failing], reruns: new Map([['test', 3]]) });
    expect(decided.action).toEqual({ kind: 'stop', reason: 'real_failures', failures: [failing] });
  });

  test('an unavailable check is never passed', () => {
    const missing = check('3', 'deploy', 'unavailable');
    expect(decideCi({ ...input, head: [missing] }).action).toEqual({
      kind: 'rerun',
      checks: ['3'],
    });
  });

  test('a check failing on the re-run base commit is accepted as already failing', () => {
    const head = [check('1', 'build', 'passed'), check('2', 'test', 'failed')];
    const base = [check('9', 'test', 'failed')];
    const decided = decideCi({ ...input, head, base });
    expect(decided.classes.map((entry) => entry.kind)).toEqual(['passed', 'base_failing']);
    expect(decided.action).toEqual({
      kind: 'ready',
      basis: 'forge',
      flaky: [],
      baseFailing: ['test'],
    });
  });

  test('a base check that passed or is unavailable does not excuse a failure', () => {
    const head = [check('2', 'test', 'failed')];
    for (const verdict of ['passed', 'unavailable'] as const) {
      const base = [check('9', 'test', verdict)];
      expect(decideCi({ ...input, head, base }).classes[0]?.kind).toBe('retry');
    }
  });

  test('a real failure stops even while other checks wait or rerun', () => {
    const real = check('2', 'test', 'failed');
    const head = [check('1', 'build', 'pending'), real, check('3', 'lint', 'failed')];
    const decided = decideCi({ ...input, head, reruns: new Map([['test', 3]]) });
    expect(decided.action).toEqual({ kind: 'stop', reason: 'real_failures', failures: [real] });
  });

  test('with no CI at all, ready rests on a passed verify and says so', () => {
    expect(decideCi({ ...input, head: [], ci: 'none' }).action).toEqual({
      kind: 'ready',
      basis: 'edgar_verify',
      flaky: [],
      baseFailing: [],
    });
  });

  test.each(['failed', 'unavailable', 'pending', 'no_checks'] as const)(
    'with no CI and a verify that is %s, it stops unverified',
    (verify) => {
      expect(decideCi({ ...input, head: [], ci: 'none', verify }).action).toEqual({
        kind: 'stop',
        reason: 'unverified',
        failures: [],
      });
    },
  );

  test('a check that did not run is no proof: with only skipped checks CI waits, never ready', () => {
    const head = [check('1', 'scan', 'skipped')];
    const decided = decideCi({ ...input, head });
    expect(decided.action).toEqual({ kind: 'wait' });
    expect(decided.classes.map((entry) => entry.kind)).toEqual(['skipped']);
  });

  test('a skipped check beside one that ran neither blocks nor counts as run', () => {
    const head = [check('1', 'scan', 'skipped'), check('2', 'test', 'passed')];
    expect(decideCi({ ...input, head }).action).toEqual({
      kind: 'ready',
      basis: 'forge',
      flaky: [],
      baseFailing: [],
    });
  });

  test('once nothing ran on the head and CI counts as none, ready rests on verify, never on CI', () => {
    const head = [check('1', 'scan', 'skipped')];
    expect(decideCi({ ...input, head, ci: 'none' }).action).toMatchObject({
      kind: 'ready',
      basis: 'edgar_verify',
    });
    expect(decideCi({ ...input, head, ci: 'none', verify: 'failed' }).action).toMatchObject({
      kind: 'stop',
      reason: 'unverified',
    });
  });

  test('every forge check fails on the base too: not ready', () => {
    const head = [check('1', 'build', 'failed'), check('2', 'test', 'failed')];
    const base = [check('8', 'build', 'failed'), check('9', 'test', 'failed')];
    for (const verify of ['unproved', 'no_checks'] as const)
      expect(decideCi({ ...input, head, base, verify }).action).toEqual({
        kind: 'stop',
        reason: 'unproved',
        failures: [],
      });
  });

  test("every forge check fails on the base too and Edgar's checks passed: ready on them, naming the base failures", () => {
    const head = [check('2', 'test', 'failed')];
    const base = [check('9', 'test', 'failed')];
    expect(decideCi({ ...input, head, base }).action).toEqual({
      kind: 'ready',
      basis: 'edgar_verify',
      flaky: [],
      baseFailing: ['test'],
    });
  });

  test("forge CI passed and the project's own checks proved nothing: not ready", () => {
    expect(decideCi({ ...input, verify: 'unproved' }).action).toEqual({
      kind: 'stop',
      reason: 'unproved',
      failures: [],
    });
  });
});
