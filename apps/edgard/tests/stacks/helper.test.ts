import { describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import { stopped } from '@edgar/runtime';
import {
  callHelper,
  environmentText,
  helperArguments,
  stackHelper,
  stackUser,
  stackVerbs,
} from '../../src/stacks/helper';

const run = '0195f0a0-0000-7000-8000-0000000000a1';

describe('helperArguments', () => {
  test('calls the helper through sudo as the stack user with the verb, the project, the slot and the run, and nothing else', () => {
    for (const verb of stackVerbs)
      expect(helperArguments(verb, { project: 'web-2', slot: 12, run })).toEqual(
        ok(['sudo', '-n', '-u', stackUser, stackHelper, verb, 'web-2', '12', run]),
      );
  });

  test('refuses every project that is not a project name', () => {
    const projects = ['', 'Web', '-web', 'web/api', '../web', 'web api', 'w'.repeat(64), 'web\n'];
    for (const project of projects) {
      const refused = helperArguments('up', { project, slot: 1, run });
      expect(refused.ok ? undefined : refused.error.code).toBe('error_stack_call_invalid');
    }
  });

  test('refuses every slot outside 1 to 999 and every slot that is not whole', () => {
    for (const slot of [0, -1, 1000, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const refused = helperArguments('health', { project: 'web', slot, run });
      expect(refused.ok ? undefined : refused.error.code).toBe('error_stack_call_invalid');
    }
  });

  test('refuses every run id that is not a lowercase uuid', () => {
    const runs = ['', 'run-1', run.toUpperCase(), `${run} `, `${run}/..`, run.replaceAll('-', '')];
    for (const id of runs) {
      const refused = helperArguments('down', { project: 'web', slot: 1, run: id });
      expect(refused.ok ? undefined : refused.error.code).toBe('error_stack_call_invalid');
    }
  });
});

describe('environmentText', () => {
  test('writes one single-quoted line per variable, sorted by name', () => {
    expect(environmentText({ WEB_URL: 'http://127.0.0.1:4000', API_URL: 'a $b `c`' })).toBe(
      "API_URL='a $b `c`'\nWEB_URL='http://127.0.0.1:4000'\n",
    );
    expect(environmentText({})).toBe('');
  });
});

describe('callHelper', () => {
  test("runs the helper as the stack user, never as root, and hands it the stack's variables on its input", async () => {
    const steps: string[] = [];
    const capture = async (argv: readonly string[], input?: string) => {
      steps.push(`run ${argv.join(' ')} <<< ${input ?? 'nothing'}`);
      return { code: 0, output: '' };
    };
    const target = { project: 'web', slot: 2, run };
    const exit = await callHelper(
      { effects: { capture }, callMilliseconds: 60_000 },
      'up',
      target,
      {
        API_URL: 'http://127.0.0.1:4000',
      },
    );
    expect(exit).toEqual(ok({ code: 0, output: '' }));
    expect(steps).toEqual([
      `run sudo -n -u ${stackUser} ${stackHelper} up web 2 ${run} <<< API_URL='http://127.0.0.1:4000'\n`,
    ]);
  });

  test('runs nothing when a value is refused', async () => {
    const ran: string[] = [];
    const capture = async (argv: readonly string[]) => {
      ran.push(argv.join(' '));
      return { code: 0, output: '' };
    };
    const refused = await callHelper(
      { effects: { capture }, callMilliseconds: 60_000 },
      'up',
      { project: 'Web', slot: 1, run },
      {},
    );
    expect(refused.ok ? undefined : refused.error.code).toBe('error_stack_call_invalid');
    expect(ran).toEqual([]);
  });

  test('stops a helper call that runs past its time, and names the timeout', async () => {
    const steps: string[] = [];
    const capture = async (
      argv: readonly string[],
      _input: string | undefined,
      signal: AbortSignal,
    ) => {
      steps.push(argv.join(' '));
      await stopped(signal);
      steps.push('stopped');
      return { code: 137, output: '' };
    };
    const target = { project: 'web', slot: 2, run };
    const hung = await callHelper({ effects: { capture }, callMilliseconds: 5 }, 'up', target, {});
    expect(hung.ok ? undefined : hung.error.code).toBe('error_stack_helper_timed_out');
    expect(hung.ok ? undefined : hung.error.progress).toBe('sent_without_answer');
    expect(steps).toEqual([`sudo -n -u ${stackUser} ${stackHelper} up web 2 ${run}`, 'stopped']);
  });
});
