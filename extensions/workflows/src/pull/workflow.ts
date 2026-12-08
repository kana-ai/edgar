import type { Problem, Result } from '@edgar/core';
import {
  defaultRetryPolicy,
  defineLocalStep,
  defineRemoteStep,
  defineWaitStep,
  defineWorkflow,
  type Step,
  type Workflow,
} from '@edgar/engine';
import { z } from 'zod';
import type { CardPorts } from '../shared/ports';
import {
  ApplyAnswer,
  Halt,
  Proved,
  Refused,
  Reviewable,
  Reviewed,
  RunInput,
} from '../shared/state';
import { roundSteps, verifyStep } from '../card/workflow';
import { cardAgents, evidenceSeconds } from '../card/catalog';
import { agentStep, checksSeconds, idempotent, pushSeconds } from '../shared/define';
import { applyPrompt, discussPrompt, pullReviewPrompt } from '../shared/prompts';
import { Reply } from '../shared/reply';
import { chosen, discussed, noted, offered } from './answers';
import { posted, reviewCollected } from './review';
import { Opened, Posted, Unreviewable, writerWaitSeconds } from './state';
import {
  applied,
  caughtUp,
  checkedOut,
  closed,
  fixesFound,
  handedFixes,
  passed,
  pullChecked,
  pushedFixes,
  replied,
  restarted,
  reviewRetaken,
  started,
  threaded,
  writable,
  writableAgain,
} from './steps';

/** The name pr.review runs under. */
export const pullReviewWorkflow = 'pr.review';

/** How long the question after a review waits for an answer before it closes, leaving what it asked about open. */
const askSeconds = 24 * 3600;

/** What the question after a review ends with: the person's answer, or null once it closed unanswered. */
const Asked = z.union([ApplyAnswer, z.null()]);

/** What a checkout of the pull request ends with: the state for its checks, or why there is none. */
const checkout = z.union([Opened, Unreviewable]);

/**
 * The checkout of the pull request and card.to-pr's checks on it.
 * @param ports The ports.
 * @returns The steps.
 */
function openSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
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
      jumps: ['ended', 'fix', 'writer', 'threaded', 'retake'],
      input: z.union([Reviewable, Refused]),
      output: z.union([Reviewable, Halt, Posted]),
      run: (context, state) => passed(ports, context, state),
    }),
  ];
}

/**
 * The evidence, such as screenshots, of the pull request after its review when the review is posted at once, which the review shows, or of the fixes it pushed, which the review or its summary shows; a pull request a run of a card holds gets none, since that run shows its own.
 * @param ports The ports.
 * @param when After the review, or after the push.
 * @returns The step.
 */
function pictureSteps(
  ports: CardPorts,
  when: 'collect' | 'retake',
): readonly Step<unknown, unknown>[] {
  if (when === 'collect')
    return [
      idempotent(
        'collect',
        5,
        { input: Reviewed, output: Reviewed },
        (state) => state.slot.path,
        (context, state, signal) => reviewCollected(ports, context, state, signal),
        evidenceSeconds,
      ),
    ];
  return [
    idempotent(
      'retake',
      6,
      { input: Posted, output: Posted },
      (state) => state.review.pushed ?? state.pull.head,
      (context, state, signal) => reviewRetaken(ports, context, state, signal),
      evidenceSeconds,
    ),
  ];
}

/**
 * The review planned by the level the pull request's author picked, and posted on the pull request at once when it fixes nothing first, the revised suggestions posted in their threads, the fix the plan names, and the question to the author about what is left, asked again after each discussion and closed after 24 hours with no answer.
 * @param ports The ports.
 * @returns The steps.
 */
function postSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    idempotent(
      'posted',
      5,
      { input: Reviewed, output: Posted },
      (state) => state.input.item.upstreamId,
      (context, state, signal) => posted(ports, context, state, signal),
    ),
    idempotent(
      'noted',
      5,
      { input: Posted, output: Posted },
      (state) => state.input.item.upstreamId,
      (context, state, signal) => noted(ports, context, state, signal),
    ),
    defineLocalStep({
      name: 'offered',
      stage: 5,
      kind: 'local',
      show: true,
      jumps: ['replied', 'catch-up', 'fix', 'ended', 'threaded', 'retake'],
      input: Posted,
      output: z.union([Posted, Halt]),
      run: (context, state) => offered(ports, context, state),
    }),
    defineWaitStep({
      name: 'apply',
      stage: 5,
      kind: 'wait',
      on: 'person',
      timeoutSeconds: askSeconds,
      outlivesDeadline: true,
      closes: true,
      input: Posted,
      output: Asked,
    }),
    defineLocalStep({
      name: 'chosen',
      stage: 5,
      kind: 'local',
      show: true,
      jumps: ['discuss', 'noted', 'replied', 'ended'],
      input: Asked,
      output: z.union([Posted, Halt]),
      run: (context, answer) => chosen(ports, context, answer),
    }),
  ];
}

/**
 * The reviewer's answer to a person, the checkout of a branch someone else pushed to at its new head, whose checks run before the fix, and the fixer of the findings the review fixes at once or the author chose, which goes back to the checks before the push.
 * @param ports The ports.
 * @returns The steps.
 */
function talkSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    agentStep('discuss', 5, cardAgents.review, Posted, discussPrompt),
    defineLocalStep({
      name: 'discussed',
      stage: 5,
      kind: 'local',
      jumps: ['noted', 'discuss'],
      input: Reply,
      output: Posted,
      run: (context, reply) => discussed(ports, context, reply),
    }),
    idempotent(
      'catch-up',
      5,
      { input: Posted, output: checkout },
      (state) => state.input.item.upstreamId,
      (context, state, signal) => caughtUp(ports, context, state, signal),
      checksSeconds,
    ),
    defineLocalStep({
      name: 'caught-up',
      stage: 5,
      kind: 'local',
      jumps: ['verify', 'threaded', 'retake', 'ended'],
      input: checkout,
      output: z.union([Proved, Posted, Halt]),
      run: (context, state) => restarted(ports, context, state),
    }),
    agentStep('fix', 5, cardAgents.fix, Posted, applyPrompt),
    defineLocalStep({
      name: 'fixed',
      stage: 5,
      kind: 'local',
      show: true,
      jumps: ['verify', 'fix', 'ended', 'threaded', 'retake'],
      input: Reply,
      output: z.union([Proved, Posted, Halt]),
      run: (context, reply) => applied(ports, context, reply),
    }),
  ];
}

/**
 * The claim of the pull request's branch before the push, shown once, the wait while another run keeps the push off, which outlives the run's deadline as the wait on a person does, bounded by its own count, and the step after the wait, which tries the claim again unshown, so a review that waits shows one claim.
 * @param ports The ports.
 * @returns The steps.
 */
function writerSteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    defineLocalStep({
      name: 'writer',
      stage: 6,
      kind: 'local',
      show: true,
      jumps: ['push', 'writer-wait', 'threaded', 'retake', 'ended'],
      input: Posted,
      output: z.union([Posted, Halt]),
      run: (context, state) => writable(ports, context, state),
    }),
    defineWaitStep({
      name: 'writer-wait',
      stage: 6,
      kind: 'wait',
      on: 'time',
      timeoutSeconds: writerWaitSeconds,
      outlivesDeadline: true,
      input: Posted,
      output: z.unknown(),
    }),
    defineLocalStep({
      name: 'writer-again',
      stage: 6,
      kind: 'local',
      jumps: ['push', 'writer-wait', 'threaded', 'retake', 'ended'],
      input: z.unknown(),
      output: z.union([Posted, Halt]),
      run: (context) => writableAgain(ports, context),
    }),
  ];
}

/**
 * The step that pushes the fixes to the pull request's branch, with a push's limit, since a push sends every file and commit one request after another; its lookup finds a push a lost answer left.
 * @param ports The ports.
 * @returns The step.
 */
function pushStep(ports: CardPorts): Step<unknown, unknown> {
  return defineRemoteStep({
    kind: 'remote',
    delivery: 'lookup',
    retry: defaultRetryPolicy,
    name: 'push',
    stage: 6,
    display: 'commit',
    runSeconds: pushSeconds,
    input: Posted,
    output: Posted,
    target: (state) => state.input.item.upstreamId,
    call: (context, state, _key, signal) => pushedFixes(ports, context, state, signal),
    lookup: (context, _key, signal) => fixesFound(ports, context, signal),
  });
}

/**
 * The claim of the pull request's branch with its wait, the push of the fixes, its hand-over to the card run whose branch it went to, the way back to a head the branch moved to meanwhile, the review posted as the fix's summary when it was not posted yet, else the word in each applied note's thread with the withdrawal of the request for changes once no blocker is open, the way back to the author's answers while findings stay open, the summary on the pull request, and the last step.
 * @param ports The ports.
 * @returns The steps.
 */
function replySteps(ports: CardPorts): readonly Step<unknown, unknown>[] {
  return [
    ...writerSteps(ports),
    pushStep(ports),
    defineLocalStep({
      name: 'handed',
      stage: 6,
      kind: 'local',
      input: Posted,
      output: Posted,
      run: (context, state) => handedFixes(ports, context, state),
    }),
    ...pictureSteps(ports, 'retake'),
    idempotent(
      'threaded',
      6,
      { input: Posted, output: Posted },
      (state) => state.input.item.upstreamId,
      (context, state, signal) => threaded(ports, context, state, signal),
    ),
    defineLocalStep({
      name: 'replied',
      stage: 6,
      kind: 'local',
      show: true,
      jumps: ['ended', 'noted', 'catch-up', 'threaded', 'retake'],
      input: Posted,
      output: z.union([Posted, Halt]),
      run: (context, state) => replied(ports, context, state),
    }),
    defineLocalStep({
      name: 'ended',
      stage: 6,
      kind: 'local',
      input: z.union([Posted, Halt]),
      output: Posted,
      run: (_context, outcome) => closed(outcome),
    }),
  ];
}

/**
 * The pr.review workflow: a pull request a person opened, checked out with its base merged in, checked, reviewed and bounced with card.to-pr's own steps. The review level the pull request's author picked, read when the review is planned, says how much EDGAR fixes before it asks. At the default level, Just fix it, EDGAR then fixes every upheld finding at once, checks the fix and pushes one commit to the pull request's own branch, and posts the review after it, each finding marked fixed in that commit or open, with notes on the open ones. A finding on a protected path is never fixed without a person: the review asks the pull request's author about it, talks with the team there, and fixes only what the author approves, round after round, until every finding is applied or the author skips the rest. A branch someone else pushes to before or during a fix is caught up with, at most three times: the same findings are fixed on its new head, which is checked again and never reviewed again. It comments or asks for changes, and never approves or merges: a person does. An outside author's pull request is never checked out.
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
      ...pictureSteps(ports, 'collect'),
      ...postSteps(ports),
      ...talkSteps(ports),
      ...replySteps(ports),
    ],
  });
}
