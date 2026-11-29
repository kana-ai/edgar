import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { errors } from '../../src/error';
import { dueChecks, runChecks, type CheckExit, type ProjectCheck } from '../../src/flows/verify';

const checks: readonly ProjectCheck[] = [
  { name: 'lint', run: 'bun run lint' },
  { name: 'test', run: 'bun test' },
];
const broken = problem(errors, 'error_plan_drifted', { expected: 'a', found: 'b' });

/**
 * Builds a fake port that answers per check name and records the calls.
 * @param answers The answer per check name.
 * @returns The port and the names it ran, in order.
 */
function fakePort(answers: Readonly<Record<string, Result<CheckExit, Problem>>>) {
  const ran: string[] = [];
  const runCheck = (check: ProjectCheck): Promise<Result<CheckExit, Problem>> => {
    ran.push(check.name);
    return Promise.resolve(answers[check.name] ?? ok({ exitCode: 0, timedOut: false }));
  };
  return { ran, runCheck };
}

describe('runChecks', () => {
  test('goes on only when every check passed, run one after the other', async () => {
    const port = fakePort({});
    const outcome = await runChecks(checks, port.runCheck, new AbortController().signal);
    expect(outcome.verdict).toBe('passed');
    expect(outcome.checks.map((check) => check.verdict)).toEqual(['passed', 'passed']);
    expect(port.ran).toEqual(['lint', 'test']);
  });

  test('a non-zero exit code fails the check and the whole', async () => {
    const port = fakePort({ lint: ok({ exitCode: 1, timedOut: false }) });
    const outcome = await runChecks(checks, port.runCheck, new AbortController().signal);
    expect(outcome.verdict).toBe('failed');
    expect(outcome.checks[0]).toEqual({
      name: 'lint',
      verdict: 'failed',
      exitCode: 1,
      problem: undefined,
    });
  });

  test('keeps the output of a failed check only', async () => {
    const port = fakePort({
      lint: ok({ exitCode: 1, timedOut: false, output: 'src/a.ts: unused import' }),
      test: ok({ exitCode: 0, timedOut: false, output: 'all good' }),
    });
    const outcome = await runChecks(checks, port.runCheck, new AbortController().signal);
    expect(outcome.checks.map((check) => check.output)).toEqual([
      'src/a.ts: unused import',
      undefined,
    ]);
  });

  test.each([
    ['a missing exit code', ok({ exitCode: null, timedOut: false })],
    ['a timeout', ok({ exitCode: 0, timedOut: true })],
    ['a port error', err(broken)],
  ])('%s is unavailable, never passed', async (_name, answer) => {
    const port = fakePort({ test: answer });
    const outcome = await runChecks(checks, port.runCheck, new AbortController().signal);
    expect(outcome.checks[1]?.verdict).toBe('unavailable');
    expect(outcome.verdict).toBe('unavailable');
  });

  test('keeps how long each check ran, as the port measured it', async () => {
    const port = fakePort({
      lint: ok({ exitCode: 1, timedOut: false, output: 'unused import', seconds: 12 }),
      test: ok({ exitCode: 0, timedOut: false, seconds: 40 }),
    });
    const outcome = await runChecks(checks, port.runCheck, new AbortController().signal);
    expect(outcome.checks.map((check) => check.seconds)).toEqual([12, 40]);
  });

  test('an advisory check that fails is kept as advisory and does not fail the whole', async () => {
    const advisory: readonly ProjectCheck[] = [
      { name: 'lint', run: 'bun run lint', required: false },
      { name: 'test', run: 'bun test' },
    ];
    const port = fakePort({ lint: ok({ exitCode: 1, timedOut: false, output: 'style' }) });
    const outcome = await runChecks(advisory, port.runCheck, new AbortController().signal);
    expect(outcome.verdict).toBe('passed');
    expect(outcome.checks[0]).toMatchObject({ name: 'lint', verdict: 'failed', advisory: true });
    expect(outcome.checks[1]?.advisory).toBeUndefined();
  });

  test('a required check that fails still fails the whole', async () => {
    const required: readonly ProjectCheck[] = [
      { name: 'lint', run: 'bun run lint', required: true },
    ];
    const port = fakePort({ lint: ok({ exitCode: 1, timedOut: false }) });
    const outcome = await runChecks(required, port.runCheck, new AbortController().signal);
    expect(outcome.verdict).toBe('failed');
  });

  test('a port error keeps its problem code', async () => {
    const port = fakePort({ test: err(broken) });
    const outcome = await runChecks(checks, port.runCheck, new AbortController().signal);
    expect(outcome.checks[1]?.problem?.code).toBe('error_plan_drifted');
  });

  test('a failure outranks an unavailable check', async () => {
    const port = fakePort({
      lint: ok({ exitCode: null, timedOut: false }),
      test: ok({ exitCode: 2, timedOut: false }),
    });
    const outcome = await runChecks(checks, port.runCheck, new AbortController().signal);
    expect(outcome.verdict).toBe('failed');
  });

  test('after an abort the checks not yet run are pending and never started', async () => {
    const controller = new AbortController();
    const ran: string[] = [];
    const runCheck = (check: ProjectCheck): Promise<Result<CheckExit, Problem>> => {
      ran.push(check.name);
      controller.abort();
      return Promise.resolve(ok({ exitCode: 0, timedOut: false }));
    };
    const outcome = await runChecks(checks, runCheck, controller.signal);
    expect(ran).toEqual(['lint']);
    expect(outcome.checks.map((check) => check.verdict)).toEqual(['passed', 'pending']);
    expect(outcome.verdict).toBe('pending');
  });

  test.each([
    ['bash', 'bash: line 1: bun: command not found'],
    ['sh', 'sh: 1: bun: not found'],
    ['env', 'env: ‘bun’: No such file or directory'],
  ])('a check whose program %s cannot find is a missing command', async (_shell, output) => {
    const port = fakePort({ test: ok({ exitCode: 2, timedOut: false, output }) });
    const outcome = await runChecks(checks, port.runCheck, new AbortController().signal);
    expect(outcome.checks[1]?.problem?.code).toBe('error_check_command_missing');
  });

  test.each([
    ['bash', 'bash: line 1: ./scripts/check.sh: No such file or directory'],
    ['sh', 'sh: 1: ./scripts/check.sh: not found'],
  ])('a script path %s cannot find is a missing command', async (_shell, output) => {
    const script: readonly ProjectCheck[] = [{ name: 'script', run: './scripts/check.sh --all' }];
    const port = fakePort({ script: ok({ exitCode: 2, timedOut: false, output }) });
    const outcome = await runChecks(script, port.runCheck, new AbortController().signal);
    expect(outcome.checks[0]?.problem?.code).toBe('error_check_command_missing');
  });

  test('exit code 127 is a missing command whatever the output says', async () => {
    const port = fakePort({ lint: ok({ exitCode: 127, timedOut: false }) });
    const outcome = await runChecks(checks, port.runCheck, new AbortController().signal);
    expect(outcome.checks[0]?.verdict).toBe('unavailable');
    expect(outcome.checks[0]?.problem?.code).toBe('error_check_command_missing');
  });

  test("a not found line for another name in the check's own output is an ordinary failure", async () => {
    const output = 'sh: 1: left-pad: not found\nerror: Cannot find module "bun-types": not found';
    const port = fakePort({ test: ok({ exitCode: 1, timedOut: false, output }) });
    const outcome = await runChecks(checks, port.runCheck, new AbortController().signal);
    expect(outcome.checks[1]?.verdict).toBe('failed');
    expect(outcome.checks[1]?.problem).toBeUndefined();
  });

  test('zero checks is its own verdict, which cannot claim passed', async () => {
    const port = fakePort({});
    const outcome = await runChecks([], port.runCheck, new AbortController().signal);
    expect(outcome).toEqual({ verdict: 'no_checks', checks: [] });
    expect(port.ran).toEqual([]);
  });
});

describe('dueChecks', () => {
  const scoped: readonly ProjectCheck[] = [
    { name: 'always', run: 'true' },
    { name: 'web', run: 'true', paths: ['web/**'] },
    { name: 'docs', run: 'true', paths: ['docs/**', '*.md'] },
  ];

  test('keeps a check with no globs and those whose globs match a changed path', () => {
    const due = dueChecks(scoped, '/srv/slots/a', ['web/src/app.ts', 'go.mod']);
    expect(due.map((check) => check.name)).toEqual(['always', 'web']);
  });

  test('skips every path-scoped check the change does not touch', () => {
    expect(dueChecks(scoped, '/srv/slots/a', ['go.mod']).map((check) => check.name)).toEqual([
      'always',
    ]);
  });
});
