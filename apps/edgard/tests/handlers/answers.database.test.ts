import { AccessSection } from '@edgar/configuration';
import { routes } from '@edgar/contracts';
import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { createQuestionsAnswer } from '../../src/handlers/answers';
import { contextOf, seedProject, seedRun, seedStep } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(async () => {
  await fresh.drop();
});

const access = AccessSection.parse({
  default_role: 'none',
  grants: [
    { email: 'operator@example.com', role: 'operator', project: 'alpha' },
    { email: 'author@example.com', role: 'operator', github_id: 583231 },
  ],
});
const answer = createQuestionsAnswer({ database, release: 'test-release', access });
const alpha = await seedProject(database, 'alpha');
const beta = await seedProject(database, 'beta');
const operator = await contextOf('operator@example.com', access);
const author = await contextOf('author@example.com', access);
const viewer = await contextOf('viewer@example.com', {
  default_role: 'none',
  grants: [{ email: 'viewer@example.com', role: 'viewer', project: 'alpha' }],
});

/**
 * Seeds a run that waits on a person at a question step.
 * @param project The project id.
 * @returns The run and question ids.
 */
async function asking(project: string) {
  const run = await seedRun(database, project, {
    status: 'waiting',
    waiting_on: 'person',
    started_at: new Date(),
  });
  await database.updateTable('runs').set({ wait_signal: 'review' }).where('id', '=', run).execute();
  const question = await seedStep(database, run, {
    name: 'ask',
    seq: 0,
    stage: 0,
    kind: 'wait',
    status: 'waiting',
    started_at: new Date(),
  });
  return { run, question };
}

/**
 * Seeds a card.to-pr run that waits on a person at one of its waits, with the question that wait asked.
 * @param waitStep The wait step.
 * @param options The options the question offers.
 * @returns The run and question ids.
 */
async function cardAsking(waitStep: string, options: readonly string[]) {
  const run = await seedRun(database, alpha, {
    status: 'waiting',
    waiting_on: 'person',
    started_at: new Date(),
  });
  await database
    .updateTable('runs')
    .set({ workflow: 'card.to-pr', wait_signal: waitStep })
    .where('id', '=', run)
    .execute();
  const question = await seedStep(database, run, {
    name: waitStep,
    seq: 0,
    stage: 4,
    kind: 'wait',
    status: 'waiting',
    started_at: new Date(),
  });
  await database
    .insertInto('questions')
    .values({
      run_id: run,
      wait_step: waitStep,
      prompt: 'Should I try one more round, or stop?',
      options: jsonb(options.map((optionId) => ({ optionId, label: optionId.replace('_', ' ') }))),
    })
    .execute();
  return { run, question };
}

/**
 * Seeds a card.to-pr run that asked once at a wait, was answered, and now waits on a person again, with the question its current wait asked.
 * @param earlier The wait the first question asked at.
 * @param current The wait the run waits at now: the same name for a question asked again, another for a new question.
 * @param options The options the current question offers.
 * @returns The run, the earlier question and the current one.
 */
async function askedAgain(earlier: string, current: string, options: readonly string[]) {
  const { run, question } = await cardAsking(current, options);
  await database
    .updateTable('steps')
    .set({ iteration: 1, seq: 1 })
    .where('id', '=', question)
    .execute();
  const older = await seedStep(database, run, {
    name: earlier,
    seq: 0,
    stage: 4,
    kind: 'wait',
    status: 'succeeded',
    started_at: new Date(),
    finished_at: new Date(),
  });
  return { run, older, question };
}

/**
 * Reads a run's status and the dedupe keys of its kept signals.
 * @param run The run.
 * @returns The status and the keys, oldest first.
 */
async function woken(run: string) {
  const row = await database
    .selectFrom('runs')
    .select('status')
    .where('id', '=', run)
    .executeTakeFirstOrThrow();
  const keys = await database
    .selectFrom('signals')
    .select('dedupe_key')
    .where('run_id', '=', run)
    .orderBy('created_at')
    .execute();
  return { status: row.status, keys: keys.map((key) => key.dedupe_key) };
}

/**
 * Reads the payloads of a run's kept signals.
 * @param run The run.
 * @returns The payloads, oldest first.
 */
async function payloads(run: string) {
  const rows = await database
    .selectFrom('signals')
    .select('payload')
    .where('run_id', '=', run)
    .orderBy('created_at')
    .execute();
  return rows.map((row) => row.payload);
}

/**
 * Seeds a run stopped at its budget: it waits on a person at the budget signal, in its open agent step, after a budget stop.
 * @param project The project id.
 * @returns The run and the agent step's ids.
 */
async function budgetStopped(project: string) {
  const run = await seedRun(database, project, {
    status: 'waiting',
    waiting_on: 'person',
    started_at: new Date(),
  });
  await database
    .updateTable('runs')
    .set({ wait_signal: 'budget', event_count: 1 })
    .where('id', '=', run)
    .execute();
  const step = await seedStep(database, run, {
    name: 'write',
    seq: 0,
    stage: 0,
    kind: 'agent',
    status: 'running',
    started_at: new Date(),
  });
  await database
    .insertInto('step_events')
    .values({
      run_id: run,
      n: 1,
      epoch: 0,
      type: 'budget_stop',
      actor_kind: 'engine',
      actor_id: 'test',
      release: 'test-release',
      data: jsonb({
        capMicroUsd: 2_000_000,
        spentMicroUsd: 2_020_081,
        question: { signal: 'budget', recommendedAddMicroUsd: 2_000_000 },
      }),
    })
    .execute();
  return { run, step };
}

describe('questionsAnswer', () => {
  test('answers a budget question with the decision the budget gate reads, and wakes the run', async () => {
    const { run, step } = await budgetStopped(alpha);
    const input = routes.questionsAnswer.input.parse({ questionId: step, optionId: 'continue' });
    const done = await answer(input, operator);
    const signals = await database
      .selectFrom('signals')
      .select(['name', 'dedupe_key', 'payload', 'answered'])
      .where('run_id', '=', run)
      .execute();
    expect(done.ok ? 'ok' : done.error.code).toBe('ok');
    expect(signals).toEqual([
      {
        name: 'budget',
        dedupe_key: 'budget:1',
        payload: { decision: 'continue', addMicroUsd: 2_000_000 },
        answered: { email: 'operator@example.com', answer: 'Continue with $2.00 more' },
      },
    ]);
  });

  test('refuses a budget answer that is neither continue nor stop, and keeps nothing', async () => {
    const { run, step } = await budgetStopped(alpha);
    const input = routes.questionsAnswer.input.parse({ questionId: step, text: 'more please' });
    const refused = await answer(input, operator);
    const signals = await database
      .selectFrom('signals')
      .select('name')
      .where('run_id', '=', run)
      .execute();
    expect(refused.ok ? undefined : refused.error.code).toBe('error_answer_unreadable');
    expect(signals).toEqual([]);
  });

  test('keeps an instruction alone on a wait that can go on, and an option with an instruction beside it', async () => {
    const blocked = await cardAsking('blocked', ['one_more_round', 'stop']);
    const alone = await answer(
      routes.questionsAnswer.input.parse({
        questionId: blocked.question,
        text: 'Use GO 1.27.2 instead',
      }),
      operator,
    );
    const park = await cardAsking('park', ['one_more_round', 'ship', 'stop']);
    const beside = await answer(
      routes.questionsAnswer.input.parse({
        questionId: park.question,
        optionId: 'one_more_round',
        text: 'Keep the public API',
      }),
      operator,
    );
    expect([alone.ok, beside.ok]).toEqual([true, true]);
    expect(await payloads(blocked.run)).toEqual([{ text: 'Use GO 1.27.2 instead' }]);
    const kept = await database
      .selectFrom('signals')
      .select('answered')
      .where('run_id', '=', blocked.run)
      .executeTakeFirstOrThrow();
    expect(kept.answered).toEqual({
      email: 'operator@example.com',
      answer: 'Use GO 1.27.2 instead',
    });
    expect(await payloads(park.run)).toEqual([
      { answer: 'one_more_round', text: 'Keep the public API' },
    ]);
  });

  test('refuses an answer the waiting step cannot read, naming the options, and keeps nothing', async () => {
    const { run, question } = await cardAsking('hold', ['ship', 'stop']);
    const refused = await answer(
      routes.questionsAnswer.input.parse({ questionId: question, text: 'Open it anyway' }),
      operator,
    );
    const status = await database
      .selectFrom('runs')
      .select('status')
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    expect(refused.ok ? 'ok' : [refused.error.code, refused.error.kind]).toEqual([
      'error_answer_unreadable',
      'invalid',
    ]);
    expect(refused.ok ? '' : refused.error.message).toContain('"ship", "stop"');
    expect(await payloads(run)).toEqual([]);
    expect(status.status).toBe('waiting');
    const shipped = await answer(
      routes.questionsAnswer.input.parse({ questionId: question, optionId: 'ship', text: 'Fine' }),
      operator,
    );
    expect(shipped.ok).toBe(true);
    expect(await payloads(run)).toEqual([{ answer: 'ship', text: 'Fine' }]);
  });

  test("names the forge account the person's grant links as who answered, so a pull request's author can approve from the web, and nobody for a person whose grant links none", async () => {
    const linked = await asking(alpha);
    const unlinked = await asking(alpha);
    const choice = (question: string) =>
      routes.questionsAnswer.input.parse({ questionId: question, optionId: 'apply_all' });
    const done = [
      (await answer(choice(linked.question), author)).ok,
      (await answer(choice(unlinked.question), operator)).ok,
    ];
    expect(done).toEqual([true, true]);
    expect([await payloads(linked.run), await payloads(unlinked.run)]).toEqual([
      [{ answer: 'apply_all', by: '583231' }],
      [{ answer: 'apply_all' }],
    ]);
  });

  test('answers with a signal on the wait signal, which wakes the run', async () => {
    const { run, question } = await asking(alpha);
    const input = routes.questionsAnswer.input.parse({ questionId: question, optionId: 'ship' });
    const done = await answer(input, operator);
    const after = await database
      .selectFrom('runs')
      .select(['status', 'event_count'])
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    const signals = await database
      .selectFrom('signals')
      .select(['name', 'dedupe_key', 'payload'])
      .where('run_id', '=', run)
      .execute();
    expect(done).toEqual({ ok: true, value: { runId: run, version: after.event_count } });
    expect(after.status).toBe('pending');
    expect(signals).toEqual([
      { name: 'review', dedupe_key: `question:${question}`, payload: { answer: 'ship' } },
    ]);
  });

  test('refuses an option the question does not offer, then takes one it does', async () => {
    const { run, question } = await asking(alpha);
    await database
      .insertInto('questions')
      .values({
        run_id: run,
        wait_step: 'ask',
        prompt: 'Ship it?',
        options: jsonb([{ optionId: 'ship', label: 'Ship' }]),
      })
      .execute();
    const pick = (optionId: string) =>
      answer(routes.questionsAnswer.input.parse({ questionId: question, optionId }), operator);
    const refused = await pick('stop');
    const kept = await database
      .selectFrom('signals')
      .select('id')
      .where('run_id', '=', run)
      .execute();
    expect([refused.ok ? 'ok' : refused.error.code, kept.length]).toEqual([
      'error_answer_option_unknown',
      0,
    ]);
    expect((await pick('ship')).ok).toBe(true);
  });

  test('refuses an answered question, a viewer, an unknown question and a hidden one', async () => {
    const open = await asking(alpha);
    const hidden = await asking(beta);
    const text = (questionId: string) =>
      routes.questionsAnswer.input.parse({ questionId, text: 'Go ahead.' });
    const earlier = await seedStep(database, open.run, {
      name: 'earlier',
      seq: 1,
      stage: 0,
      kind: 'wait',
      status: 'succeeded',
      started_at: new Date(),
      finished_at: new Date(),
    });
    const passed = await answer(text(earlier), operator);
    await answer(text(open.question), operator);
    const refused = [
      await answer(text(open.question), operator),
      await answer(text((await asking(alpha)).question), viewer),
      await answer(text(crypto.randomUUID()), operator),
      await answer(text(hidden.question), operator),
    ];
    expect([passed, ...refused].map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'error_question_superseded',
      'error_question_closed',
      'error_access_denied',
      'error_question_not_found',
      'error_question_not_found',
    ]);
  });

  test("keeps an earlier question's answer on the question the run asks again at the same wait, and wakes the run", async () => {
    const { run, older, question } = await askedAgain('blocked', 'blocked', [
      'one_more_round',
      'stop',
    ]);
    const done = await answer(
      routes.questionsAnswer.input.parse({ questionId: older, optionId: 'one_more_round' }),
      operator,
    );
    expect(done.ok ? 'ok' : done.error.code).toBe('ok');
    expect(await woken(run)).toEqual({ status: 'pending', keys: [`question:${question}`] });
    expect(await payloads(run)).toEqual([{ answer: 'one_more_round' }]);
  });

  test('keeps one answer when the same earlier button is pressed twice', async () => {
    const { run, older, question } = await askedAgain('blocked', 'blocked', [
      'one_more_round',
      'stop',
    ]);
    const press = () =>
      answer(routes.questionsAnswer.input.parse({ questionId: older, optionId: 'stop' }), operator);
    const codes = [await press(), await press()].map((result) =>
      result.ok ? 'ok' : result.error.code,
    );
    expect(codes).toEqual(['ok', 'error_question_closed']);
    expect(await woken(run)).toEqual({ status: 'pending', keys: [`question:${question}`] });
  });

  test("refuses an earlier question's option that the question asked again does not offer", async () => {
    const { run, older } = await askedAgain('blocked', 'blocked', ['one_more_round', 'stop']);
    const refused = await answer(
      routes.questionsAnswer.input.parse({ questionId: older, optionId: 'ship' }),
      operator,
    );
    expect(refused.ok ? 'ok' : refused.error.code).toBe('error_answer_option_unknown');
    expect(await woken(run)).toEqual({ status: 'waiting', keys: [] });
  });

  test('refuses an earlier question while the run waits on a different one, or once it ended', async () => {
    const other = await askedAgain('blocked', 'park', ['one_more_round', 'ship', 'stop']);
    const ended = await askedAgain('blocked', 'blocked', ['one_more_round', 'stop']);
    await database
      .updateTable('runs')
      .set({ status: 'cancelled', waiting_on: null, wait_signal: null, finished_at: new Date() })
      .where('id', '=', ended.run)
      .execute();
    const press = (questionId: string) =>
      answer(routes.questionsAnswer.input.parse({ questionId, optionId: 'stop' }), operator);
    const codes = [await press(other.older), await press(ended.older)].map((result) =>
      result.ok ? 'ok' : result.error.code,
    );
    expect(codes).toEqual(['error_question_superseded', 'error_question_closed']);
    expect([(await woken(other.run)).keys, (await woken(ended.run)).keys]).toEqual([[], []]);
  });
});
