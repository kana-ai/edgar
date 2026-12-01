import { err, ok, type Problem, type Result } from '@edgar/core';
import {
  defaultRetryPolicy,
  defineLocalStep,
  defineRemoteStep,
  defineWorkflow,
  type Step,
  type Workflow,
} from '@edgar/engine';
import { z } from 'zod';
import type { CardPorts } from '../shared/ports';
import { Halt, Proved, Refused, Reviewable, Reviewed, RunInput, stop } from '../shared/state';
import { fixSteps, roundSteps, verifyStep } from '../card/workflow';
import { checksSeconds, idempotent } from '../shared/define';
import { pullReviewPrompt } from '../shared/prompts';
import {
  checkedOut,
  fixesFound,
  Opened,
  passed,
  pullChecked,
  pushedFixes,
  replied,
  settled,
  started,
  Unreviewable,
} from './steps';

/** The name pr.review runs under. */
export const pullReviewWorkflow = 'pr.review';

/**
 * The checkout of the pull request and card.to-pr's checks on it.
 * @param ports The ports.
 * @returns The steps.
 */
function openSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  const checkout = z.union([Opened, Unreviewable]);
  return [
    idempotent(
      'slot',
      0,
      { input: RunInput, output: checkout },
      (input) => input.item.upstreamId,
      (context, input, signal) => checkedOut(ports, context, input, signal),
      checksSeconds,
    ),
    defineLocalStep({
      name: 'checked-out',
      stage: 0,
      kind: 'local',
      jumps: ['ended'],
      input: checkout,
      output: z.union([Proved, Halt]),
      run: (context, state) => started(ports, context, state),
    }),
    verifyStep(ports, pullChecked),
    defineLocalStep({
      name: 'passed',
      stage: 4,
      kind: 'local',
      show: true,
      jumps: ['ended'],
      input: z.union([Reviewable, Refused]),
      output: z.union([Reviewable, Halt]),
      run: (context, state) => passed(ports, context, state),
    }),
  ];
}

/**
 * The push of the fixes, the word on the pull request and the last step.
 * @param ports The ports.
 * @returns The steps.
 */
function replySteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    defineRemoteStep({
      kind: 'remote',
      delivery: 'lookup',
      retry: defaultRetryPolicy,
      name: 'push',
      stage: 6,
      display: 'commit',
      input: Reviewed,
      output: Reviewed,
      target: (state) => state.input.item.upstreamId,
      call: (context, state, _key, signal) => pushedFixes(ports, context, state, signal),
      lookup: (context, _key, signal) => fixesFound(ports, context, signal),
    }),
    defineLocalStep({
      name: 'replied',
      stage: 6,
      kind: 'local',
      show: true,
      input: Reviewed,
      output: Reviewed,
      run: (context, state) => replied(ports, context, state),
    }),
    defineLocalStep({
      name: 'ended',
      stage: 6,
      kind: 'local',
      input: z.union([Reviewed, Halt]),
      output: Reviewed,
      run: async (_context, outcome) => ('halt' in outcome ? err(stop(outcome.halt)) : ok(outcome)),
    }),
  ];
}

/**
 * The pr.review workflow: a pull request a person opened, checked out with its base merged in, checked, reviewed and bounced with card.to-pr's own steps; for a team member, the upheld findings are fixed and the fixes pushed to the pull request's own branch. It never approves or merges: a person does. An outside author's pull request is never checked out.
 * shortcut: an outside author's pull request gets no review yet, since reading it needs a checkout of code no team member vouched for; give it a review from the forge's diff once that is decided.
 * @param ports Every outside effect.
 * @returns The checked workflow, or the first problem with its definition.
 */
export function pullReview(ports: CardPorts): Result<Workflow, Problem> {
  return defineWorkflow({
    name: pullReviewWorkflow,
    revisable: false,
    steps: [
      ...openSteps(ports),
      ...roundSteps(ports, pullReviewPrompt),
      defineLocalStep({
        name: 'decided',
        stage: 5,
        kind: 'local',
        show: true,
        jumps: ['push', 'park'],
        input: Reviewed,
        output: Reviewed,
        run: (context, state) => settled(ports, context, state),
      }),
      ...fixSteps(ports),
      ...replySteps(ports),
    ],
  });
}
