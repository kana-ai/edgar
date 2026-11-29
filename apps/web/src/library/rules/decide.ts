import type { InputOf, OpenApproval, OpenQuestion, OutputOf } from '@edgar/contracts';
import type { Answer, Gate, GateFact, HomeNeed, Question } from '@edgar/ui/screens';
import type { z } from 'zod';
import { askedOf } from './prompt';
import { totalsOf } from './run';
import { ticketOf } from './runs';

/** The words in an approval's action that name a deploy or a secret; any other action is a merge. */
const gateWords = [
  ['deploy', /deploy|release|production/i],
  ['secret', /secret|token|credential|password/i],
] as const satisfies readonly (readonly [Gate['kind'], RegExp])[];

/**
 * Maps a run's open question to the answer screen's question.
 * @param detail The run that asked.
 * @param question The question.
 * @param position Where it sits among the questions waiting.
 * @returns The question cut into what it asks and what it explains, with the recommended option marked.
 */
export function questionOf(
  detail: OutputOf<'runsGet'>,
  question: z.output<typeof OpenQuestion>,
  position: Question['position'],
): Question {
  return {
    key: detail.runId,
    ticket: detail.ticketKey ?? detail.ticket,
    ticketHref: ticketOf(detail.ticket, detail.ticketUrl, detail.ticketKey).href,
    runTitle: detail.title,
    asked: `in stage ${detail.stage.current} of ${detail.stage.total}`,
    ...askedOf(question.prompt),
    options: question.options.map((option) => ({
      id: option.optionId,
      title: option.label,
      description: '',
      recommended: option.optionId === question.recommendation,
    })),
    position,
  };
}

/**
 * Maps an answer from the answer screen to the answer route's input: the option, with the instruction beside it when there is one, or the instruction alone.
 * @param questionId The question.
 * @param answer The answer.
 * @returns The route's input.
 */
export function answerInput(questionId: string, answer: Answer): InputOf<'questionsAnswer'> {
  if (answer.kind === 'text') return { questionId, text: answer.text };
  return answer.text === undefined
    ? { questionId, optionId: answer.id }
    : { questionId, optionId: answer.id, text: answer.text };
}

/**
 * Says what a run needs from a person, for the card beside Home.
 * @param detail The run.
 * @param changes Its changed files, when they loaded.
 * @param checks Its checks, when they loaded.
 * @returns The need, or undefined when the run needs no one.
 */
export function needOf(
  detail: OutputOf<'runsGet'>,
  changes: OutputOf<'runsChanges'> | undefined,
  checks: OutputOf<'runsChecks'> | undefined,
): HomeNeed | undefined {
  if (detail.question !== null) {
    return { kind: 'question', question: detail.question.prompt, waiting: 'on an answer' };
  }
  if (detail.approval === null) return undefined;
  return {
    kind: 'approval',
    question: detail.approval.action,
    waiting: 'on an approval',
    changes: totalsOf(changes),
    checksPassed: checks?.passed.length ?? 0,
  };
}

/**
 * Maps a run's open approval to the approval card's gate.
 * shortcut: the contract sends no kind of approval, so its kind is read from the action's words until it does.
 * @param detail The run.
 * @param approval The approval.
 * @param changes Its changed files, when they loaded.
 * @param checks Its checks, when they loaded.
 * @returns The gate; changes and checks only when they loaded.
 */
export function gateOf(
  detail: OutputOf<'runsGet'>,
  approval: z.output<typeof OpenApproval>,
  changes: OutputOf<'runsChanges'> | undefined,
  checks: OutputOf<'runsChecks'> | undefined,
): Gate {
  const facts: GateFact[] = [
    { label: 'Run', value: detail.ticketKey ?? detail.ticket, mono: true },
  ];
  if (changes !== undefined) {
    const totals = totalsOf(changes);
    facts.push({ label: 'Changes', value: `${totals.files} files`, changes: totals });
  }
  const total = (checks?.failed.length ?? 0) + (checks?.passed.length ?? 0);
  if (checks !== undefined && total > 0) {
    facts.push({
      label: 'Checks',
      value: `${checks.passed.length} of ${total} passed`,
      state: checks.failed.length > 0 ? 'failed' : 'succeeded',
    });
  }
  return {
    kind: gateWords.find(([, words]) => words.test(approval.action))?.[0] ?? 'merge',
    title: approval.action,
    description: approval.reason,
    risk: 'Needs a person',
    facts,
    footnote: 'The run waits until someone decides.',
  };
}
