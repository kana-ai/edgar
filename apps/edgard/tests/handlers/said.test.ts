import type { stepRow } from '@edgar/database';
import { describe, expect, test } from 'bun:test';
import type { z } from 'zod';
import { noteOf, summaryOf } from '../../src/handlers/said';
import { stepRecord } from './seed';

/** A value a step stores as its input or output. */
type Stored = z.input<typeof stepRow>['output'];

/**
 * Builds a succeeded agent step whose reply is the JSON of a value.
 * @param name The step name.
 * @param answer The agent's answer.
 * @returns The step.
 */
function agent(name: string, answer: unknown) {
  return stepRecord({ name, output: { text: JSON.stringify(answer) } });
}

/**
 * Builds a succeeded local or remote step with an input and an output.
 * @param name The step name.
 * @param output The stored output.
 * @param input The stored input.
 * @returns The step.
 */
function local(name: string, output: Stored, input: Stored = null) {
  return stepRecord({ name, kind: 'local', display: 'tool', input, output });
}

const pull = { number: 12, url: 'https://example.com/octo/example/pull/12' };

/**
 * Builds the CI progress of a drafted state.
 * @param stopped Whether CI stopped the pull request.
 * @param ready Whether CI decided the pull request is ready.
 * @returns The state's pull request and CI fields.
 */
function drafted(stopped: boolean, ready = false) {
  return {
    pull,
    ci: {
      reruns: {},
      base: null,
      baseRerun: false,
      ready: ready ? { kind: 'ready', basis: 'forge', flaky: [], baseFailing: [] } : null,
      stopped: stopped ? { reason: 'unverified', checks: [] } : null,
    },
  };
}

describe('summaryOf', () => {
  test('triage says what it decided, with its reason', () => {
    const work = { decision: 'work', reason: 'The header timeout is missing.', facts: [] };
    expect(summaryOf(agent('triage', work))).toEqual({
      lines: ['Decided to work on it.', 'The header timeout is missing.'],
    });
    const nothing = { decision: 'nothing', reason: 'It asks a question.', facts: [] };
    expect(summaryOf(agent('triage', nothing))?.lines).toEqual([
      'Decided to change nothing.',
      'It asks a question.',
    ]);
    const ask = { decision: 'ask', reason: 'Which branch? work or stop', facts: [] };
    expect(summaryOf(agent('triage', ask))).toBeUndefined();
  });

  test('plan shows its title, type and risk as lines, and its paths and tests as items', () => {
    const plan = {
      title: "Limit how long the sidecar's local server waits for request headers",
      type: 'security-fix',
      paths: ['sidecar/server.go'],
      tests: ['A slow client is cut off after the header timeout'],
      risk: 'low',
      riskReason: 'One setting on one server.',
      summary: 'Set a read header timeout.',
    };
    expect(summaryOf(agent('plan', plan))).toEqual({
      lines: [
        "Limit how long the sidecar's local server waits for request headers",
        'Type: security-fix',
        'Risk: low. One setting on one server.',
      ],
      items: [
        { text: 'Changes sidecar/server.go' },
        { text: 'Test: A slow client is cut off after the header timeout' },
      ],
    });
    expect(summaryOf(agent('plan', { decline: 'Nothing to change.' }))?.lines).toEqual([
      'Declined to plan it.',
      'Nothing to change.',
    ]);
  });

  test('a planner wait says until when and why, in one line', () => {
    const wait = { wait: 'The fixed release is not a day old yet.', until: '2026-01-03T04:00:00Z' };
    expect(summaryOf(agent('plan', wait))?.lines).toEqual([
      'Waits until 2026-01-03T04:00:00Z: The fixed release is not a day old yet.',
    ]);
  });

  test('a wait on other work names each run or pull request that holds it, why, and when it checks again', () => {
    const holding = {
      until: '2026-01-02T03:34:05.000Z',
      by: [
        { title: 'Upgrade docling', link: 'https://example.com/tracker/ACME-3', why: 'named' },
        { title: 'Bump docling', link: 'https://example.com/octo/example/pull/9', why: 'change' },
        { title: 'Tidy requirements', why: 'paths' },
      ],
    };
    const wait = stepRecord({
      name: 'plan-overlap-wait',
      kind: 'wait',
      display: 'tool',
      status: 'waiting',
      input: { plan: {}, holding },
    });
    expect(summaryOf(wait)).toEqual({
      lines: ['Held by 3 other runs or pull requests. Checks again at 2026-01-02T03:34:05.000Z.'],
      items: [
        { text: 'Upgrade docling (https://example.com/tracker/ACME-3): triage named it' },
        {
          text: 'Bump docling (https://example.com/octo/example/pull/9): it may make the same change',
        },
        { text: 'Tidy requirements: its plan changes a path this plan changes' },
      ],
    });
    expect(summaryOf({ ...wait, input: { plan: {} } })).toBeUndefined();
  });

  test('a finished wait on other work says it no longer waits, and a cut list says how many held it', () => {
    const by = [{ title: 'Upgrade docling', why: 'named' }];
    const finished = stepRecord({
      name: 'plan-overlap-wait',
      kind: 'wait',
      display: 'tool',
      status: 'succeeded',
      input: { holding: { until: '2026-01-02T03:34:05.000Z', by } },
    });
    expect(summaryOf(finished)?.lines).toEqual(['Waited for another run or pull request.']);
    const cut = stepRecord({
      name: 'plan-overlap-wait',
      kind: 'wait',
      display: 'tool',
      status: 'waiting',
      input: { holding: { until: '2026-01-02T03:34:05.000Z', by, total: 30 } },
    });
    expect(summaryOf(cut)?.lines).toEqual([
      'Held by 30 other runs or pull requests, 1 shown. Checks again at 2026-01-02T03:34:05.000Z.',
    ]);
  });

  test('implement names its test and the command that runs it', () => {
    const named = { test: { name: 'TestHeaderTimeout', run: 'go test ./sidecar' } };
    expect(summaryOf(agent('implement', named))?.lines).toEqual([
      'Added the test TestHeaderTimeout.',
      'Run it with: go test ./sidecar',
    ]);
    expect(summaryOf(agent('implement', { test: null }))?.lines).toEqual(['Named no test.']);
  });

  test('review lists each finding with its id and path', () => {
    const findings = [{ id: 'F1', path: 'sidecar/server.go', summary: 'No idle timeout.' }];
    expect(summaryOf(agent('review', { findings }))).toEqual({
      lines: ['Found 1 finding.'],
      items: [{ text: 'F1 in sidecar/server.go: No idle timeout.' }],
    });
    expect(summaryOf(agent('review', { findings: [] }))?.lines).toEqual(['Found nothing to fix.']);
  });

  test('bounce shows what it upheld as bad and what it dropped as muted, with the reasons', () => {
    const verdicts = {
      upheld: ['F2'],
      dropped: [{ id: 'F1', reason: 'Go sets no idle limit here.' }],
    };
    expect(summaryOf(agent('bounce', verdicts))).toEqual({
      lines: ['Upheld 1, dropped 1.'],
      items: [
        { text: 'F2 upheld', tone: 'bad' },
        { text: 'F1 dropped: Go sets no idle limit here.', tone: 'muted' },
      ],
    });
  });

  test('bounce also shows the problems it found itself and its risk of the change as it ships', () => {
    const verdicts = {
      upheld: [],
      dropped: [{ id: 'F1', reason: 'Go sets no idle limit here.' }],
      own: [{ id: 'B1', path: 'sidecar/server.go', summary: 'The timeout is never reset.' }],
      risk: 'medium',
      riskReason: 'A slow client may now be cut off early.',
    };
    expect(summaryOf(agent('bounce', verdicts))).toEqual({
      lines: [
        'Upheld 0, dropped 1, found 1 itself.',
        'Risk: medium. A slow client may now be cut off early.',
      ],
      items: [
        { text: 'F1 dropped: Go sets no idle limit here.', tone: 'muted' },
        { text: 'B1 found in sidecar/server.go: The timeout is never reset.', tone: 'bad' },
      ],
    });
  });

  test('vet gives its verdict, its risk and what no check proved', () => {
    const vetting = {
      untested: [{ what: 'A real slow client', why: 'No network test.' }],
      risk: 'low',
      riskReason: 'One setting.',
      verdict: 'ship',
    };
    expect(summaryOf(agent('vet', vetting))).toEqual({
      lines: [
        'Cleared it for a pull request.',
        'Risk: low. One setting.',
        'Not proved by any check:',
      ],
      items: [{ text: 'A real slow client: No network test.' }],
    });
  });

  test('vet that holds gives the question it asks a person and the answer it recommends, beside what the diff does', () => {
    const vetting = {
      untested: [],
      risk: 'high',
      riskReason: 'The retry writes payments twice.',
      verdict: 'hold',
      changed: 'Retries the charge after a timeout.',
      question: 'Is a second charge after a timeout acceptable?',
      recommendation: 'stop',
    };
    expect(summaryOf(agent('vet', vetting))?.lines).toEqual([
      'Held it for a person to release.',
      'Risk: high. The retry writes payments twice.',
      'Asks a person: Is a second charge after a timeout acceptable?',
      'Recommends: stop.',
    ]);
  });

  test('verify and checked list each check, or say the project lists none, or give the refusal', () => {
    const verify = {
      verdict: 'passed',
      checks: [
        { name: 'build', verdict: 'passed', exitCode: 0 },
        { name: 'lint', verdict: 'failed', exitCode: 1 },
      ],
    };
    expect(summaryOf(local('verify', { verify }))).toEqual({
      lines: ['Ran 2 checks.'],
      items: [
        { text: 'build: passed', tone: 'good' },
        { text: 'lint: failed', tone: 'bad' },
      ],
    });
    const none = { verify: { verdict: 'no_checks', checks: [] } };
    expect(summaryOf(local('checked', none))?.lines).toEqual(['This project lists no checks.']);
    const notDue = { ...none, project: { checks: [{ name: 'build' }] } };
    expect(summaryOf(local('checked', notDue))?.lines).toEqual([
      "None of the project's checks covers the paths this change touches.",
    ]);
    const refusal = {
      code: 'error_verify_failed',
      message: 'These checks did not pass: build (failed).',
    };
    expect(summaryOf(local('verify', { refusal }))?.lines).toEqual([
      'These checks did not pass: build (failed).',
    ]);
    const ended = {
      refusal: { code: 'error_check_command_missing', message: 'The check unit could not start.' },
      verify: { verdict: 'unavailable', checks: [{ name: 'unit', verdict: 'unavailable' }] },
    };
    expect(summaryOf(local('verify', ended))).toEqual({
      lines: ['The check unit could not start.'],
      items: [{ text: 'unit: unavailable', tone: 'bad' }],
    });
    expect(summaryOf(local('checked', { failures: [refusal] }))?.lines).toEqual([
      'The checks refused the change.',
      'These checks did not pass: build (failed).',
    ]);
  });

  test('draft and opened give the pull request link', () => {
    expect(summaryOf(local('draft', drafted(false)))?.lines).toEqual([
      'Pull request: https://example.com/octo/example/pull/12',
    ]);
    expect(summaryOf(local('opened', drafted(false)))?.lines).toEqual([
      'Pull request: https://example.com/octo/example/pull/12',
    ]);
  });

  test('cuts a long line to its limit', () => {
    const work = { decision: 'work', reason: 'x'.repeat(1000), facts: [] };
    expect(summaryOf(agent('triage', work))?.lines[1]).toHaveLength(300);
  });

  test('an unknown step, a reply that is not JSON or one of another shape has no summary', () => {
    expect(summaryOf(agent('seen', { decision: 'work' }))).toBeUndefined();
    expect(summaryOf(stepRecord({ name: 'triage', output: { text: 'not json' } }))).toBeUndefined();
    expect(summaryOf(agent('plan', { title: 'only a title' }))).toBeUndefined();
    expect(summaryOf(stepRecord({ name: 'review', output: null }))).toBeUndefined();
  });
});

describe('noteOf', () => {
  test('base on a card that is not a bug says it was skipped', () => {
    expect(noteOf(local('base', { proof: 'not_a_bug' }))).toEqual({
      text: 'Skipped: not a bug card',
      tone: 'muted',
    });
    expect(noteOf(local('base', { proof: 'fails_on_base' }))).toBeUndefined();
    const refusal = { code: 'error_base_unproven', message: 'The test passes on the base.' };
    expect(noteOf(local('base', { refusal }))).toEqual({ text: 'Test not proven', tone: 'bad' });
    expect(noteOf(local('verify', { refusal }))).toEqual({ text: 'Skipped', tone: 'muted' });
  });

  test('verify says the checks failed, that the project sets none, or that none was due for the paths changed', () => {
    const refusal = {
      code: 'error_verify_failed',
      message: 'These checks did not pass: build (failed).',
    };
    expect(noteOf(local('verify', { refusal }))).toEqual({ text: 'Checks failed', tone: 'bad' });
    const none = { verify: { verdict: 'no_checks', checks: [] } };
    expect(noteOf(local('verify', none))).toEqual({ text: 'No checks set', tone: 'bad' });
    const notDue = { ...none, project: { checks: [{ name: 'build' }] } };
    expect(noteOf(local('verify', notDue))).toEqual({ text: 'No check due', tone: 'muted' });
    const passed = { verify: { verdict: 'passed', checks: [] } };
    expect(noteOf(local('verify', passed))).toBeUndefined();
    const lint = { name: 'lint', verdict: 'failed', exitCode: 1 };
    const unproved = { verify: { verdict: 'unproved', checks: [lint] } };
    expect(noteOf(local('verify', unproved))).toEqual({ text: 'Nothing proved', tone: 'bad' });
    expect(summaryOf(local('verify', unproved))?.lines).toEqual([
      'Ran 1 check.',
      'None proves the change: each fails on the base commit too or is advisory.',
    ]);
    const ended = {
      refusal: { code: 'error_check_command_missing', message: 'The check unit could not start.' },
      verify: { verdict: 'unavailable', checks: [{ name: 'unit', verdict: 'unavailable' }] },
    };
    expect(noteOf(local('verify', ended))).toEqual({ text: 'Checks failed', tone: 'bad' });
    const reviewed = {
      verify: { verdict: 'failed', checks: [{ name: 'unit', verdict: 'failed' }] },
    };
    expect(noteOf(local('verify', reviewed))).toEqual({ text: 'Checks failed', tone: 'bad' });
    expect(summaryOf(local('verify', reviewed))?.items).toEqual([
      { text: 'unit: failed', tone: 'bad' },
    ]);
  });

  test('a CI cycle after CI decided says it was skipped, and ready leaves a stopped draft', () => {
    expect(noteOf(local('ci-2', drafted(true), drafted(true)))).toEqual({
      text: 'Skipped',
      tone: 'muted',
    });
    expect(noteOf(local('ci-1', drafted(true), drafted(false)))).toBeUndefined();
    expect(noteOf(local('ready', drafted(true), drafted(true)))).toEqual({
      text: 'Left as a draft',
      tone: 'bad',
    });
    expect(noteOf(local('ready', drafted(false, true), drafted(false, true)))).toBeUndefined();
  });

  test('a CI cycle a real failure passed on says it was skipped, and ready on no CI says so', () => {
    const failing = {
      ...drafted(false),
      ci: { ...drafted(false).ci, failing: { check: 'build', tail: null } },
    };
    expect(noteOf(local('ci-2', failing, failing))).toEqual({ text: 'Skipped', tone: 'muted' });
    const ready = drafted(false, true);
    const none = {
      ...ready,
      ci: {
        ...ready.ci,
        ready: { kind: 'ready', basis: 'edgar_verify', flaky: [], baseFailing: [] },
      },
    };
    expect(noteOf(local('ready', none, none))).toEqual({ text: 'No CI', tone: 'muted' });
  });

  test('a stage gate that jumped past its stage says the project turned it off, and one that started it says nothing', () => {
    const skipped = { ...local('stage-bounce', null), jump_to: 'round' };
    const started = { ...local('stage-bounce', null), jump_to: 'bounce' };
    const triage = { ...local('stage-triage', null), jump_to: null };
    expect(noteOf(skipped)).toEqual({ text: 'Skipped: turned off', tone: 'muted' });
    expect([noteOf(started), noteOf(triage)]).toEqual([undefined, undefined]);
  });

  test('a step with nothing to correct has no note', () => {
    expect(noteOf(agent('plan', { decline: 'No.' }))).toBeUndefined();
    expect(noteOf(local('base', null))).toBeUndefined();
  });
});
