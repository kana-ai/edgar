import { describe, expect, test } from 'bun:test';
import { checksOf, VerifyOutput } from '../../src/handlers/checks';

describe('checksOf', () => {
  test('splits the checks that did not pass from those that did, with no duration or log stored', () => {
    const output = VerifyOutput.parse({
      slot: { path: '/srv/slots/a', base: 'a'.repeat(40) },
      verify: {
        verdict: 'passed',
        checks: [
          { name: 'lint', verdict: 'passed', exitCode: 0 },
          { name: 'test', verdict: 'failed', exitCode: 1 },
          { name: 'types', verdict: 'unavailable', exitCode: null },
        ],
      },
    });
    expect(checksOf(output)).toEqual({
      failed: [
        { id: '2', name: 'test', durationSeconds: 0 },
        { id: '3', name: 'types', durationSeconds: 0 },
      ],
      passed: [{ id: '1', name: 'lint', durationSeconds: 0 }],
    });
  });

  test('shows how long each check ran, and says when a failed check fails the same way on the base commit', () => {
    const output = VerifyOutput.parse({
      verify: {
        verdict: 'passed',
        checks: [
          { name: 'lint', verdict: 'passed', exitCode: 0, seconds: 14 },
          { name: 'workflows', verdict: 'failed', exitCode: 1, failsOnBase: true, seconds: 3 },
        ],
      },
    });
    expect(checksOf(output)).toEqual({
      failed: [
        {
          id: '2',
          name: 'workflows',
          durationSeconds: 3,
          error: 'It fails the same way on the base commit, so it does not block this change.',
        },
      ],
      passed: [{ id: '1', name: 'lint', durationSeconds: 14 }],
    });
  });

  test('quotes the lines a failed check fails with on the base commit too, and reads a check that fails there another way', () => {
    const output = VerifyOutput.parse({
      refusal: {
        code: 'error_checks_environment',
        message: 'The checks fail without my change too.',
      },
      outputs: [{ check: 'unit', tail: 'Error: reset' }],
      verify: {
        verdict: 'failed',
        checks: [
          {
            name: 'suites',
            verdict: 'failed',
            exitCode: 1,
            failsOnBase: true,
            baseLines: '`FAILED 1 of 12 suites`',
          },
          {
            name: 'unit',
            verdict: 'failed',
            exitCode: 1,
            failsOnBaseDifferently: true,
            baseLines: '`Error: refused`',
          },
        ],
      },
    });
    expect(checksOf(output).failed.map((check) => check.error)).toEqual([
      'It fails the same way on the base commit, so it does not block this change. There it prints `FAILED 1 of 12 suites`.',
      'Error: reset',
    ]);
  });

  test('shows how long a failed check of a refused verify ran', () => {
    const output = VerifyOutput.parse({
      refusal: {
        code: 'error_verify_failed',
        message: 'These checks did not pass: build (failed).',
      },
      outputs: [{ check: 'build', tail: 'error: cannot find module ./fix', seconds: 96 }],
    });
    expect(checksOf(output).failed).toEqual([
      {
        id: 'failed-1',
        name: 'build',
        durationSeconds: 96,
        error: 'error: cannot find module ./fix',
      },
    ]);
  });

  test('says a failed check is advisory when the project marks it not required', () => {
    const output = VerifyOutput.parse({
      verify: {
        verdict: 'passed',
        checks: [{ name: 'lint', verdict: 'failed', exitCode: 1, advisory: true, seconds: 2 }],
      },
    });
    expect(checksOf(output).failed).toEqual([
      {
        id: '1',
        name: 'lint',
        durationSeconds: 2,
        error: 'The project marks this check advisory, so it does not block this change.',
      },
    ]);
  });

  test('shows a refused verify as one failed check with the refusal, key shapes redacted', () => {
    const key = `ghp_${'r'.repeat(36)}`;
    const output = VerifyOutput.parse({
      refusal: { code: 'error_verify_failed', message: `test failed near ${key}` },
    });
    expect(checksOf(output)).toEqual({
      failed: [
        { id: 'verify', name: 'verify', durationSeconds: 0, error: 'test failed near [redacted]' },
      ],
      passed: [],
    });
  });

  test('shows each failed check of a refused verify with the end of its output, key shapes redacted, so the run page says why', () => {
    const key = `ghp_${'r'.repeat(36)}`;
    const output = VerifyOutput.parse({
      refusal: {
        code: 'error_verify_failed',
        message: 'These checks did not pass: build (failed), lint (failed).',
      },
      outputs: [
        { check: 'build', tail: `error: cannot find module ./fix near ${key}` },
        { check: 'lint', tail: 'src/fix.ts:3 unused variable' },
      ],
    });
    expect(checksOf(output, ['build', 'lint', 'test'])).toEqual({
      failed: [
        {
          id: 'failed-1',
          name: 'build',
          durationSeconds: 0,
          error: 'error: cannot find module ./fix near [redacted]',
        },
        { id: 'failed-2', name: 'lint', durationSeconds: 0, error: 'src/fix.ts:3 unused variable' },
      ],
      passed: [],
      notRun: [{ id: 'listed-3', name: 'test' }],
    });
  });

  test('shows each check of a refused verify that kept their results, with the end of its output or the refusal', () => {
    const message = 'The check unit could not start.';
    const output = VerifyOutput.parse({
      refusal: { code: 'error_check_command_missing', message },
      outputs: [{ check: 'build', tail: 'error: cannot find module ./fix', seconds: 9 }],
      verify: {
        verdict: 'unavailable',
        checks: [
          { name: 'lint', verdict: 'passed', exitCode: 0, seconds: 4 },
          { name: 'build', verdict: 'failed', exitCode: 1, seconds: 9 },
          { name: 'unit', verdict: 'unavailable', exitCode: 127, seconds: 0 },
        ],
      },
    });
    expect(checksOf(output, ['lint', 'build', 'unit'])).toEqual({
      failed: [
        { id: '2', name: 'build', durationSeconds: 9, error: 'error: cannot find module ./fix' },
        { id: '3', name: 'unit', durationSeconds: 0, error: message },
      ],
      passed: [{ id: '1', name: 'lint', durationSeconds: 4 }],
    });
  });

  test("lists the project's checks with no result as not run", () => {
    const output = VerifyOutput.parse({
      verify: { verdict: 'passed', checks: [{ name: 'lint', verdict: 'passed', exitCode: 0 }] },
    });
    expect(checksOf(output, ['lint', 'test'])).toEqual({
      failed: [],
      passed: [{ id: '1', name: 'lint', durationSeconds: 0 }],
      notRun: [{ id: 'listed-2', name: 'test' }],
    });
    expect(checksOf(undefined, ['lint'])).toEqual({
      failed: [],
      passed: [],
      notRun: [{ id: 'listed-1', name: 'lint' }],
    });
  });

  test('lists the checks a pull request review read with the checks it failed before any fix, never refusing the stored state', () => {
    const output = VerifyOutput.parse({
      verify: { verdict: 'failed', checks: [{ name: 'unit', verdict: 'failed', exitCode: 1 }] },
    });
    expect(checksOf(output, ['unit'])).toMatchObject({
      failed: [{ name: 'unit' }],
      passed: [],
    });
  });

  test('says when the project lists no checks', () => {
    const none = VerifyOutput.parse({ verify: { verdict: 'no_checks', checks: [] } });
    expect([checksOf(none), checksOf(undefined, [])]).toEqual([
      { failed: [], passed: [], listed: false },
      { failed: [], passed: [], listed: false },
    ]);
    expect(checksOf(undefined)).toEqual({ failed: [], passed: [] });
  });

  test('lists every check as not run when the project lists checks and none covered the change, never as a project with none', () => {
    const none = VerifyOutput.parse({ verify: { verdict: 'no_checks', checks: [] } });
    expect(checksOf(none, ['lint', 'test'])).toEqual({
      failed: [],
      passed: [],
      notRun: [
        { id: 'listed-1', name: 'lint' },
        { id: 'listed-2', name: 'test' },
      ],
    });
  });

  test('refuses an output whose checks have another shape', () => {
    const parsed = VerifyOutput.safeParse({
      verify: {
        verdict: 'passed',
        checks: [{ name: 'lint', verdict: 'ok', exitCode: 0, log: '' }],
      },
    });
    expect(parsed.success).toBe(false);
  });
});
