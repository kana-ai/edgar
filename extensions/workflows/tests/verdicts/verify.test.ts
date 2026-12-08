import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { errors } from '../../src/error';
import {
  againstBase,
  brokenEnvironment,
  dueChecks,
  runChecks,
  type CheckExit,
  type ProjectCheck,
} from '../../src/verdicts/verify';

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

  test.each([127, 126])(
    'exit code %d is a check that could not start whatever the output says',
    async (exitCode) => {
      const port = fakePort({ lint: ok({ exitCode, timedOut: false, seconds: 1 }) });
      const outcome = await runChecks(checks, port.runCheck, new AbortController().signal);
      expect(outcome.checks[0]).toMatchObject({ verdict: 'unavailable', exitCode, seconds: 1 });
      expect(outcome.checks[0]?.problem?.code).toBe('error_check_command_missing');
    },
  );

  test('a check whose program the host lacks neither fails nor proves the change: the whole is unproved, even beside a check that proves it', async () => {
    const missing = ok({ exitCode: 127, timedOut: false });
    const passing = ok({ exitCode: 0, timedOut: false });
    const alone = fakePort({ lint: missing, test: passing });
    const outcome = await runChecks(checks, alone.runCheck, new AbortController().signal);
    expect(outcome.verdict).toBe('unproved');
  });

  test('a real failure beside a check whose program the host lacks still fails the change', async () => {
    const port = fakePort({
      lint: ok({ exitCode: 127, timedOut: false }),
      test: ok({ exitCode: 1, timedOut: false, output: 'FAIL one test' }),
    });
    const outcome = await runChecks(checks, port.runCheck, new AbortController().signal);
    expect(outcome.verdict).toBe('failed');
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

describe('runChecks on a network failure', () => {
  const one: readonly ProjectCheck[] = [{ name: 'test', run: 'bun install && bun test' }];

  /**
   * A port that answers each run of the check in turn, and the pauses asked for.
   * @param answers The answers, one per run.
   * @returns The port, the run count and the pauses.
   */
  function inTurn(answers: readonly Result<CheckExit, Problem>[]) {
    const seen = { runs: 0, pauses: [] as number[] };
    const runCheck = (): Promise<Result<CheckExit, Problem>> => {
      const answer = answers[seen.runs] ?? ok({ exitCode: 0, timedOut: false });
      seen.runs += 1;
      return Promise.resolve(answer);
    };
    const pause = async (milliseconds: number): Promise<void> => {
      seen.pauses.push(milliseconds);
    };
    return { seen, runCheck, pause };
  }

  test('runs a check that failed on the network once more after two minutes, and its pass passes', async () => {
    const port = inTurn([
      ok({
        exitCode: 1,
        timedOut: false,
        output: 'error: Could not resolve host: registry.example.com',
      }),
    ]);
    const outcome = await runChecks(one, port.runCheck, new AbortController().signal, port.pause);
    expect(outcome.verdict).toBe('passed');
    expect(port.seen).toEqual({ runs: 2, pauses: [120_000] });
  });

  test('runs once more when every agent user was busy', async () => {
    const busy: Problem = {
      code: 'error_check_busy',
      kind: 'unavailable',
      message: 'Every agent user is busy.',
      fix: 'Wait.',
    };
    const port = inTurn([err(busy)]);
    const outcome = await runChecks(one, port.runCheck, new AbortController().signal, port.pause);
    expect(outcome.verdict).toBe('passed');
    expect(port.seen.runs).toBe(2);
  });

  test('runs a real failure once, and a network failure at most twice', async () => {
    const real = inTurn([ok({ exitCode: 1, timedOut: false, output: 'expected 2, got 3' })]);
    await runChecks(one, real.runCheck, new AbortController().signal, real.pause);
    const flaky = ok({ exitCode: 1, timedOut: false, output: 'read ECONNRESET' });
    const twice = inTurn([flaky, flaky, flaky]);
    const outcome = await runChecks(one, twice.runCheck, new AbortController().signal, twice.pause);
    expect(real.seen).toEqual({ runs: 1, pauses: [] });
    expect(twice.seen.runs).toBe(2);
    expect(outcome.verdict).toBe('failed');
  });

  test('does not run again once the run is aborted', async () => {
    const controller = new AbortController();
    const port = inTurn([ok({ exitCode: 1, timedOut: false, output: '503 Service Unavailable' })]);
    const pause = async (): Promise<void> => controller.abort();
    await runChecks(one, port.runCheck, controller.signal, pause);
    expect(port.seen.runs).toBe(1);
  });
});

describe('againstBase', () => {
  const red = (output: string) => ok({ exitCode: 1, timedOut: false, output });

  test('a failure on the base commit with another output names the check environment, unless another failure passes there', async () => {
    const signal = new AbortController().signal;
    const change = fakePort({ lint: red('port 4101'), test: red('fail') });
    const ran = await runChecks(checks, change.runCheck, signal);
    const both = await againstBase(
      ran,
      checks,
      fakePort({ lint: red('port 4102'), test: red('x') }).runCheck,
      new Set(),
      signal,
    );
    expect(brokenEnvironment(both.checks)?.code).toBe('error_checks_environment');
    const one = await againstBase(
      ran,
      checks,
      fakePort({ lint: red('port 4102') }).runCheck,
      new Set(),
      signal,
    );
    expect(one.checks.map((check) => check.passesOnBase)).toEqual([undefined, true]);
    expect(brokenEnvironment(one.checks)).toBeUndefined();
  });

  test('a check that passed on the base commit earlier in the run is not run there again', async () => {
    const signal = new AbortController().signal;
    const ran = await runChecks(checks, fakePort({ test: red('fail') }).runCheck, signal);
    const base = fakePort({ test: red('x') });
    const marked = await againstBase(ran, checks, base.runCheck, new Set(['test']), signal);
    expect(base.ran).toEqual([]);
    expect(marked.verdict).toBe('failed');
  });
});

describe('againstBase by the lines that fail', () => {
  const suites: readonly ProjectCheck[] = [{ name: 'suites', run: 'bin/acme-tests' }];
  const missing = [
    'acme-tests: ERROR: perf-analyzer/tests is not in this checkout - it was removed or moved; take it out of bin/acme-tests',
    'acme-tests: FAILED 1 of 12 suites: perf-analyzer/tests',
  ];
  const summary = (tests: number) => [`ℹ tests ${tests}`, `ℹ pass ${tests}`, 'ℹ fail 0'];
  const red = (lines: readonly string[]) =>
    ok({ exitCode: 1, timedOut: false, output: lines.join('\n') });

  /**
   * Runs the check on the change, then on the base commit.
   * @param change The output lines on the change.
   * @param base The output lines on the base commit.
   * @returns The outcome after the base run.
   */
  async function judgedOn(change: readonly string[], base: readonly string[]) {
    const signal = new AbortController().signal;
    const ran = await runChecks(suites, fakePort({ suites: red(change) }).runCheck, signal);
    return againstBase(ran, suites, fakePort({ suites: red(base) }).runCheck, new Set(), signal);
  }

  test('the same failing suite with other pass counts already fails on the base, so the run goes on unproved and quotes its lines', async () => {
    const marked = await judgedOn([...summary(13), ...missing], [...summary(12), ...missing]);
    expect(marked.verdict).toBe('unproved');
    expect(marked.checks[0]).toMatchObject({
      failsOnBase: true,
      baseLines:
        '`ℹ fail 0 / acme-tests: ERROR: perf-analyzer/tests is not in this checkout - it was removed or moved; take it out of bin/acme-tests / acme-tests: FAILED 1 of 12 suites: perf-analyzer/tests`',
    });
    expect(marked.checks[0]?.baseOutput).toBeUndefined();
    expect(brokenEnvironment(marked.checks)).toBeUndefined();
  });

  test('a change that adds a failing line to a failure already on the base is its own failure, not a broken environment', async () => {
    const added = 'AssertionError: expected the widget to render';
    const marked = await judgedOn(
      [...summary(13), added, ...missing],
      [...summary(12), ...missing],
    );
    expect(marked.verdict).toBe('failed');
    expect(marked.checks[0]?.failsOnBase).toBeUndefined();
    expect(marked.checks[0]?.baseOutput).toBeUndefined();
    expect(marked.checks[0]?.baseLines).toStartWith('`ℹ fail 0 / acme-tests: ERROR:');
    expect(brokenEnvironment(marked.checks)).toBeUndefined();
  });

  test('lines that differ from the base only in their numbers are another failure, the broken environment', async () => {
    const marked = await judgedOn(
      ['ℹ tests 13', 'ℹ fail 1', 'FAILED (failures=2)', 'Error: refused at port 4101'],
      ['ℹ tests 13', 'ℹ fail 0', 'FAILED (failures=1)', 'Error: refused at port 4102'],
    );
    expect(marked.verdict).toBe('failed');
    expect(marked.checks[0]?.failsOnBase).toBeUndefined();
    expect(marked.checks[0]?.baseOutput).toBeDefined();
    expect(brokenEnvironment(marked.checks)?.code).toBe('error_checks_environment');
  });

  test('a base line the change does not show at all is another failure, the broken environment', async () => {
    const marked = await judgedOn(
      ['Error: suite perf/tests is missing', 'AssertionError: expected the widget to render'],
      ['Error: suite perf/tests is missing', 'Error: connect ECONNREFUSED'],
    );
    expect(marked.checks[0]?.baseOutput).toBe(
      'Error: suite perf/tests is missing\nError: connect ECONNREFUSED',
    );
    expect(brokenEnvironment(marked.checks)?.code).toBe('error_checks_environment');
  });

  test('a duration, a clock time, a timestamp or a hex id in a failing line does not tell the two runs apart', async () => {
    const marked = await judgedOn(
      [
        'Error: suite timed out after 1532 ms',
        'FAIL tests/widget.test.ts (3.2 s)',
        'error at 2026-12-08T03:10:00Z in run 9f8e7d6c5b4a, failed at 03:10:04',
      ],
      [
        'Error: suite timed out after 1611 ms',
        'FAIL tests/widget.test.ts (2.9 s)',
        'error at 2026-12-07T19:31:12Z in run 0a1b2c3d4e5f, failed at 19:31:16',
      ],
    );
    expect(marked.checks[0]?.failsOnBase).toBe(true);
    expect(marked.verdict).toBe('unproved');
  });

  test('an output with no line that says an error or a failure must match the base whole', async () => {
    const marked = await judgedOn(['listening on port 4101'], ['listening on port 4102']);
    expect(marked.checks[0]?.failsOnBase).toBeUndefined();
    expect(marked.verdict).toBe('failed');
  });

  test('a check whose failing lines share nothing with the base keeps the verdict it had', async () => {
    const marked = await judgedOn(
      ['Error: cannot find module ./widget'],
      ['Error: connect ECONNREFUSED 127.0.0.1:5432'],
    );
    expect(marked.verdict).toBe('failed');
    expect(marked.checks[0]).toMatchObject({
      baseOutput: 'Error: connect ECONNREFUSED 127.0.0.1:5432',
      baseLines: '`Error: connect ECONNREFUSED 127.0.0.1:5432`',
    });
    expect(marked.checks[0]?.failsOnBase).toBeUndefined();
    expect(brokenEnvironment(marked.checks)?.code).toBe('error_checks_environment');
  });
});

describe('what proves a change', () => {
  const signal = new AbortController().signal;
  const red = (output: string) => ok({ exitCode: 1, timedOut: false, output });

  /**
   * Runs the checks on the change, then each failed one on the base commit.
   * @param project The project's checks.
   * @param change The answers on the change.
   * @param base The answers on the base commit.
   * @returns The outcome after the base run.
   */
  async function judged(
    project: readonly ProjectCheck[],
    change: Readonly<Record<string, Result<CheckExit, Problem>>>,
    base: Readonly<Record<string, Result<CheckExit, Problem>>>,
  ) {
    const ran = await runChecks(project, fakePort(change).runCheck, signal);
    return againstBase(ran, project, fakePort(base).runCheck, new Set(), signal);
  }

  test('one check failing on the base proves nothing', async () => {
    const only = checks.slice(1);
    const outcome = await judged(only, { test: red('fail a') }, { test: red('fail a') });
    expect(outcome.checks[0]?.failsOnBase).toBe(true);
    expect(outcome.verdict).toBe('unproved');
  });

  test('only advisory checks prove nothing', async () => {
    const advisory = checks.map((check) => ({ ...check, required: false }));
    const port = fakePort({ lint: red('x'), test: red('y') });
    expect((await runChecks(advisory, port.runCheck, signal)).verdict).toBe('unproved');
  });

  test('an advisory failure beside a passed required check is passed', async () => {
    const mixed: readonly ProjectCheck[] = [
      { name: 'lint', run: 'bun run lint', required: false },
      { name: 'test', run: 'bun test' },
    ];
    const port = fakePort({ lint: red('x') });
    expect((await runChecks(mixed, port.runCheck, signal)).verdict).toBe('passed');
  });

  test('a real failure beside a base failure is failed', async () => {
    const outcome = await judged(checks, { lint: red('l'), test: red('t') }, { lint: red('l') });
    expect(outcome.verdict).toBe('failed');
  });

  test('a base failure beside a passed required check is passed', async () => {
    const outcome = await judged(checks, { lint: red('l') }, { lint: red('l') });
    expect(outcome.checks[0]?.failsOnBase).toBe(true);
    expect(outcome.verdict).toBe('passed');
  });

  test('no check to run stays no_checks after the base run', async () => {
    const outcome = await judged([], {}, {});
    expect(outcome.verdict).toBe('no_checks');
  });
});
