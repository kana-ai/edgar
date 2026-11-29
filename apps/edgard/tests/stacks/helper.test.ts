import { describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import {
  callHelper,
  environmentText,
  helperArguments,
  stackHelper,
  stackVerbs,
} from '../../src/stacks/helper';

const run = '0195f0a0-0000-7000-8000-0000000000a1';

describe('helperArguments', () => {
  test('calls the helper through sudo with the verb, the project, the slot and the run, and nothing else', () => {
    for (const verb of stackVerbs)
      expect(helperArguments(verb, { project: 'web-2', slot: 12, run })).toEqual(
        ok(['sudo', '-n', stackHelper, verb, 'web-2', '12', run]),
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
  test("writes the call's environment file in the session root before it runs the helper", async () => {
    const steps: string[] = [];
    const effects = {
      write: (path: string, text: string) => {
        steps.push(`write ${path} ${text}`);
        return ok(undefined);
      },
      capture: async (argv: readonly string[]) => {
        steps.push(`run ${argv.join(' ')}`);
        return { code: 0, output: '' };
      },
    };
    const target = { project: 'web', slot: 2, run };
    const exit = await callHelper({ effects, sessionRoot: '/srv/sessions' }, 'up', target, {
      API_URL: 'http://127.0.0.1:4000',
    });
    expect(exit).toEqual(ok({ code: 0, output: '' }));
    expect(steps).toEqual([
      `write /srv/sessions/stack-${run}-up.env API_URL='http://127.0.0.1:4000'\n`,
      `run sudo -n ${stackHelper} up web 2 ${run}`,
    ]);
  });

  test('runs nothing when the environment file cannot be written, or a value is refused', async () => {
    const ran: string[] = [];
    const capture = async (argv: readonly string[]) => {
      ran.push(argv.join(' '));
      return { code: 0, output: '' };
    };
    const unwritable = {
      effects: { write: () => ({ ok: false, error: 'read-only file system' }) as const, capture },
      sessionRoot: '/srv/sessions',
    };
    const failed = await callHelper(unwritable, 'up', { project: 'web', slot: 1, run }, {});
    expect(failed.ok ? undefined : failed.error.code).toBe('error_session_environment_unwritable');
    const writable = {
      effects: { write: () => ok(undefined), capture },
      sessionRoot: '/srv/sessions',
    };
    const refused = await callHelper(writable, 'up', { project: 'Web', slot: 1, run }, {});
    expect(refused.ok ? undefined : refused.error.code).toBe('error_stack_call_invalid');
    expect(ran).toEqual([]);
  });
});
