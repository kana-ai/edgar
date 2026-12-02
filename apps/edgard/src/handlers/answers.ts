import { cardAnswers } from '@edgar/extension-workflows';
import type { AccessSection } from '@edgar/configuration';
import type { OpenQuestion } from '@edgar/contracts';
import { err, ok, problem, runId, type Problem, type Result } from '@edgar/core';
import { read, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import { budgetSignal, sendSignal } from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';
import { act, type ActionDependencies } from './actions';
import { budgetAnswer, budgetQuestion } from './budget';
import { openQuestion } from './runs';

/** The question an answer goes to, and the signal the run waits on. */
interface Asking {
  readonly questionId: string;
  readonly signal: string;
}

/**
 * Finds, under the run's lock, the question an answer goes to: the one it names while that is open, else the question the run asks again at the same wait, since a button of an earlier message answers the same wait.
 * @param open The transaction.
 * @param questionId The question, the id of the step that asks it.
 * @returns The open question and its signal, error_question_superseded while the run waits on a person at another wait, or error_question_closed.
 */
async function openSignal(
  open: DatabaseTransaction,
  questionId: string,
): Promise<Result<Asking, Problem>> {
  const row = await open
    .selectFrom('steps')
    .innerJoin('runs', 'runs.id', 'steps.run_id')
    .select(['steps.run_id', 'steps.name', 'runs.status', 'runs.waiting_on', 'runs.wait_signal'])
    .where('steps.id', '=', questionId)
    .executeTakeFirst();
  const signal = row?.status === 'waiting' && row.waiting_on === 'person' ? row.wait_signal : null;
  if (row === undefined || signal === null)
    return err(problem(errors, 'error_question_closed', { question: questionId }));
  const current = await open
    .selectFrom('steps')
    .select('id')
    .where('run_id', '=', row.run_id)
    .where('name', '=', row.name)
    .where('status', 'in', ['waiting', 'running'])
    .orderBy('iteration', 'desc')
    .executeTakeFirst();
  return current === undefined
    ? err(problem(errors, 'error_question_superseded', { question: questionId }))
    : ok({ questionId: current.id, signal });
}

/** The answer each person wait reads, by workflow and wait step; a wait missing here takes any option its question offers, or text. */
const waitAnswers: Readonly<Record<string, Readonly<Record<string, z.ZodType>>>> = {
  'card.to-pr': cardAnswers,
};

/**
 * Checks an answer before it is kept: a chosen option must be one the question offers, and the whole answer must parse as the waiting step reads it, so the step never gets an answer it cannot take.
 * @param questionId The question, the id of the step that asks it.
 * @param asked The question row of that step, when it has one.
 * @param schema The answer the waiting step reads, when the workflow is known.
 * @param optionId The chosen option, if any.
 * @param payload The signal the answer would be.
 * @returns Nothing, error_answer_option_unknown, or error_answer_unreadable naming the options.
 */
function readableAnswer(
  questionId: string,
  asked: z.output<typeof OpenQuestion> | undefined,
  schema: z.ZodType | undefined,
  optionId: string | undefined,
  payload: JsonValue,
): Result<void, Problem> {
  if (
    optionId !== undefined &&
    asked !== undefined &&
    !asked.options.some((option) => option.optionId === optionId)
  )
    return err(
      problem(errors, 'error_answer_option_unknown', { question: questionId, option: optionId }),
    );
  if (schema === undefined || schema.safeParse(payload).success) return ok(undefined);
  const options =
    asked === undefined || asked.options.length === 0
      ? 'the options it shows'
      : asked.options.map((option) => `"${option.label}"`).join(', ');
  return err(problem(errors, 'error_answer_unreadable', { question: questionId, options }));
}

/**
 * Reads what a person answered in their words: their text, else the label of the option they chose.
 * @param input The option and the text they sent.
 * @param asked The question, for its option labels.
 * @returns The answer to quote, or nothing when they sent neither.
 */
function answerOf(
  input: { readonly optionId?: string | undefined; readonly text?: string | undefined },
  asked: z.output<typeof OpenQuestion> | undefined,
): { readonly answer?: string } {
  const label = asked?.options.find((option) => option.optionId === input.optionId)?.label;
  const said = input.text ?? label ?? input.optionId;
  return said === undefined ? {} : { answer: said };
}

/**
 * Picks the signal an answer sends: a budget question's answer becomes the decision the budget gate reads, kept once per budget stop; any other answer goes as it is.
 * @param open The transaction.
 * @param id The run.
 * @param name The signal the run waits on.
 * @param optionId The chosen option, if any.
 * @param plain The payload and dedupe key of any other answer.
 * @returns The payload and dedupe key, or error_answer_unreadable for a budget answer that is neither continue nor stop.
 */
async function signalOf(
  open: DatabaseTransaction,
  id: string,
  name: string,
  optionId: string | undefined,
  plain: { readonly payload: JsonValue; readonly dedupeKey: string },
): Promise<Result<{ readonly payload: JsonValue; readonly dedupeKey: string }, Problem>> {
  if (name !== budgetSignal) return ok(plain);
  const asked = await budgetQuestion(open, id);
  if (!asked.ok) return asked;
  return asked.value === undefined ? ok(plain) : budgetAnswer(asked.value, optionId);
}

/**
 * Reads the step a question names, with its run and the run's workflow.
 * @param dependencies The database.
 * @param questionId The question, the id of the step that asks it.
 * @returns The step, undefined when there is none, or the database failure.
 */
async function questionStep(dependencies: ActionDependencies, questionId: string) {
  return read(dependencies.database, (reader) =>
    reader
      .selectFrom('steps')
      .innerJoin('runs', 'runs.id', 'steps.run_id')
      .select(['steps.run_id', 'steps.name', 'runs.workflow'])
      .where('steps.id', '=', questionId)
      .executeTakeFirst(),
  );
}

/**
 * Names who answered as a forge comment would: the forge account id the person's grant in `[access]` links to their email, so a wait that only takes its pull request author's word counts the author's answer from the web too.
 * shortcut: a grant links a GitHub user id only, the one forge that reviews today; carry the forge beside the id once a second forge links accounts.
 * @param access The `[access]` section.
 * @param email The person's email.
 * @returns `{by}` with the id, or nothing when no grant of theirs links one.
 */
function answeredBy(access: AccessSection, email: string): { readonly by?: string } {
  const lower = email.toLowerCase();
  const id = access.grants.find((grant) => grant.email === lower && grant.github_id !== undefined);
  return id?.github_id === undefined ? {} : { by: String(id.github_id) };
}

/**
 * Builds the answer handler. A question is the step a run waits on a person at, so its id is that step's id; the answer is a signal on the run's wait signal, kept once per question, carrying `{answer: optionId}`, `{text}` or both, with `by`, the forge account the person's grant links, when it links one, or for a budget question the decision to continue with more money or stop; an option the question does not offer, or an answer the waiting step cannot read, is refused before anything is kept. A question the run asks again at the same wait takes the answers of its earlier messages, and a question of a hidden run is not found.
 * @param dependencies The database, release and `[access]`.
 * @returns The handler.
 */
export function createQuestionsAnswer(
  dependencies: ActionDependencies & { readonly access: AccessSection },
): Handler<'questionsAnswer'> {
  return async (input, context) => {
    const { questionId } = input;
    const step = await questionStep(dependencies, questionId);
    if (!step.ok) return step;
    const missing = problem(errors, 'error_question_not_found', { question: questionId });
    if (step.value === undefined) return err(missing);
    const id = runId.parse(step.value.run_id);
    const schema = waitAnswers[step.value.workflow]?.[step.value.name];
    const payload: JsonValue = {
      ...(input.optionId === undefined ? {} : { answer: input.optionId }),
      ...(input.text === undefined ? {} : { text: input.text }),
      ...answeredBy(dependencies.access, context.scope.email),
    };
    const answered = await act(
      dependencies,
      context,
      { runId: id },
      'question.answer',
      async (open) => {
        const asking = await openSignal(open, questionId);
        if (!asking.ok) return asking;
        const current = asking.value.questionId;
        const question = await openQuestion(open, id);
        if (!question.ok) return question;
        const asked = question.value?.questionId === current ? question.value : undefined;
        const readable = readableAnswer(current, asked, schema, input.optionId, payload);
        if (!readable.ok) return readable;
        const signal = await signalOf(open, id, asking.value.signal, input.optionId, {
          payload,
          dedupeKey: `question:${current}`,
        });
        if (!signal.ok) return signal;
        const sent = await sendSignal(open, {
          runId: id,
          name: asking.value.signal,
          ...signal.value,
          sender: { kind: 'member', id: context.scope.key },
          release: dependencies.release,
          answeredBy: context.scope.email,
          ...answerOf(input, asked),
        });
        return sent.ok ? ok(id) : sent;
      },
    );
    return !answered.ok && answered.error.code === 'error_run_not_found' ? err(missing) : answered;
  };
}
