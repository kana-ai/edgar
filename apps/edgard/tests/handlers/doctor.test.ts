import { describe, expect, test } from 'bun:test';
import { createDoctor, reportOf } from '../../src/handlers/doctor';
import { contextOf } from './seed';

describe('reportOf', () => {
  test('keeps each check, a skipped one as skipped, and drops the workspace path, the mount and the variable', () => {
    expect(
      reportOf({
        root: '/srv/edgar',
        ok: false,
        checks: [
          { name: 'extensions', status: 'skip', detail: 'no edgar.config.ts, so no extensions' },
          { name: 'environment', status: 'pass', detail: 'A set', variable: 'A', mount: 'm' },
          {
            name: 'projects',
            status: 'warn',
            detail: 'web runs no checks',
            fix: 'Add one.',
            code: 'error_project_checks_missing',
          },
          { name: 'database', status: 'fail', detail: 'x'.repeat(2100), fix: 'Set it.' },
        ],
      }),
    ).toEqual({
      ok: false,
      checks: [
        { name: 'extensions', status: 'skip', detail: 'no edgar.config.ts, so no extensions' },
        { name: 'environment', status: 'pass', detail: 'A set' },
        {
          name: 'projects',
          status: 'warn',
          detail: 'web runs no checks',
          fix: 'Add one.',
          code: 'error_project_checks_missing',
        },
        { name: 'database', status: 'fail', detail: 'x'.repeat(2000), fix: 'Set it.' },
      ],
    });
  });
});

describe('doctor', () => {
  test('runs the doctor on each call and answers its report', async () => {
    let runs = 0;
    const doctor = createDoctor({
      runDoctor: async () => {
        runs += 1;
        return {
          root: '/w',
          ok: true,
          checks: [{ name: 'workspace', status: 'pass', detail: 'loads' }],
        };
      },
    });
    const context = await contextOf('vic@example.com', { default_role: 'viewer' });
    const answers = [await doctor({ limit: 50 }, context), await doctor({ limit: 50 }, context)];
    expect([runs, answers[1]]).toEqual([
      2,
      {
        ok: true,
        value: {
          ok: true,
          checks: [{ name: 'workspace', status: 'pass', detail: 'loads' }],
          count: 1,
          nextCursor: null,
        },
      },
    ]);
  });

  test('pages the checks in report order, the second page starting after the first and ending the list', async () => {
    const doctor = createDoctor({
      runDoctor: async () => ({
        root: '/w',
        ok: false,
        checks: [
          { name: 'workspace', status: 'pass', detail: 'loads' },
          { name: 'database', status: 'fail', detail: 'unset' },
          { name: 'workspace', status: 'pass', detail: 'loads' },
        ],
      }),
    });
    const context = await contextOf('vic@example.com', { default_role: 'viewer' });
    const first = await doctor({ limit: 2 }, context);
    const cursor = first.ok && first.value.nextCursor !== null ? first.value.nextCursor : '';
    const second = await doctor({ cursor, limit: 2 }, context);
    const shape = (answer: typeof first) =>
      answer.ok
        ? {
            ok: answer.value.ok,
            names: answer.value.checks.map((check) => check.name),
            count: answer.value.count,
            more: answer.value.nextCursor !== null,
          }
        : answer;
    expect([shape(first), shape(second)]).toEqual([
      { ok: false, names: ['workspace', 'database'], count: 3, more: true },
      { ok: false, names: ['workspace'], count: 3, more: false },
    ]);
  });
});
