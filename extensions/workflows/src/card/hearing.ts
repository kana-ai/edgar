import { ok, problem, type CallFailure, type Result } from '@edgar/core';
import {
  defineLocalStep,
  isJump,
  Jump,
  type LocalContext,
  type LocalStep,
  type Step,
} from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import { cutAtWord, declinedText } from '../shared/messages';
import type { CardPorts, HeardPart } from '../shared/ports';
import { Drafted, Findings, type Halt, Reviewable, Reviewed, Slotted } from '../shared/state';
import { rejudged, withOutcomes } from './parts';
import { halted } from './tracker';
import { partHeld } from './vetting';

/** The agent steps a run reaches before its change has parts, which hear nothing: triage, the analyst, and the planner, which judges the endings itself. */
const unheard: ReadonlySet<string> = new Set(['triage', 'analyze', 'plan']);

/** The agent steps a run hears its parts' endings before. */
const heardAgents = [
  'implement',
  'review',
  'bounce',
  'fix',
  'vet',
  'ci-fix',
  'catch-up',
  'revet',
] as const;

/** An agent step a run hears its parts' endings before. */
type HeardAgent = (typeof heardAgents)[number];

/** The steps a hearing may send the run to. */
const heardJumps = ['plan', 'round', 'collect', 'ended', 'ready'] as const;

/** Where a hearing sends the run: on to its agent step, or to a step it may jump to. */
type Hearing = Result<unknown, CallFailure>;

/**
 * Puts a hearing before every agent step a run reaches after its plan, and sends every jump to such a step through its hearing, so no agent step of a run that planned a change across repositories is paid for before the run heard what its parts told it.
 * @param ports The ports.
 * @param steps The workflow's steps.
 * @returns The steps with the hearings.
 */
export function withHearings(
  ports: CardPorts,
  steps: readonly Step<unknown, unknown>[],
): Step<unknown, unknown>[] {
  const heard = new Set(
    steps
      .filter((step) => step.kind === 'agent' && !unheard.has(step.name))
      .map(({ name }) => name),
  );
  return steps.flatMap((step): Step<unknown, unknown>[] => {
    if (step.kind === 'local') return [rerouted(step, heard)];
    if (step.kind === 'agent' && heard.has(step.name)) return [hearingOf(ports, step), step];
    return [step];
  });
}

/**
 * Sends a local step's jumps to an agent step that is heard through that step's hearing.
 * @param step The local step.
 * @param heard The agent steps that are heard.
 * @returns The step, rerouted when it jumps to any of them.
 */
function rerouted(
  step: LocalStep<unknown, unknown, string>,
  heard: ReadonlySet<string>,
): LocalStep<unknown, unknown, string> {
  const to = (name: string) => (heard.has(name) ? `hear-${name}` : name);
  const jumps = step.jumps ?? [];
  if (!jumps.some((name) => heard.has(name))) return step;
  return {
    ...step,
    jumps: jumps.map(to),
    run: async (context, input) => {
      const result = await step.run(context, input);
      if (!result.ok || !isJump(result.value)) return result;
      return ok(new Jump(to(result.value.goto), result.value.output));
    },
  };
}

/**
 * Builds the hearing before an agent step: a hidden local step of the same stage that takes what the run's parts told it and decides, as `hearing` says.
 * @param ports The ports.
 * @param agent The agent step.
 * @returns The hearing.
 */
function hearingOf(
  ports: CardPorts,
  agent: Step<unknown, unknown>,
): LocalStep<unknown, unknown, (typeof heardJumps)[number]> {
  const name = heardAgents.find((known) => known === agent.name);
  if (name === undefined) throw new Error(`no hearing is defined before ${agent.name}`);
  return defineLocalStep({
    name: `hear-${agent.name}`,
    stage: agent.stage,
    kind: 'local',
    jumps: heardJumps,
    input: agent.input,
    output: z.unknown(),
    run: (context, state) => hearing(ports, context, name, state),
  });
}

/**
 * Hears what the run's parts told it before an agent step: before the verifier, a part declined or covered sends the plan back to the planner, or, with no replan left, ends the work loop, as each case says; the verifier takes every ending and reads how each part stands, so a part declined or covered holds the change and is judged once; after the pull request opens, the change is held by the parts and no repair is paid for.
 * @param ports The ports.
 * @param context The hearing's context, whose transaction takes the endings.
 * @param agent The agent step it comes before.
 * @param state The agent step's input.
 * @returns The input for the agent step, or the jump.
 */
async function hearing(
  ports: CardPorts,
  context: LocalContext,
  agent: HeardAgent,
  state: unknown,
): Promise<Hearing> {
  switch (agent) {
    case 'implement': {
      const slotted = Slotted.parse(state);
      return heardBefore(ports, context, slotted, (heard) =>
        declinedFor(ports, context, slotted, heard),
      );
    }
    case 'review': {
      const checked = Reviewable.parse(state);
      return heardBefore(ports, context, checked, async () => cleanRound(checked));
    }
    case 'bounce': {
      const found = Findings.parse(state);
      return heardBefore(ports, context, found, async (heard) => droppedRound(found, heard));
    }
    case 'fix': {
      const reviewed = Reviewed.parse(state);
      return heardBefore(ports, context, reviewed, async () => new Jump('collect', reviewed));
    }
    case 'vet':
      await ports.hearParts(context);
      return ok(await withOutcomes(ports, context, Reviewed.parse(state)));
    case 'ci-fix':
    case 'catch-up':
    case 'revet':
      return ok(await afterDraft(ports, context, agent, Drafted.parse(state)));
    default:
      agent satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Takes the endings the run's parts told it before the pull request opens: none goes on, and any sends the plan back to the planner, or, with no replan left, does what the step needs.
 * @param ports The ports.
 * @param context The hearing's context.
 * @param state The agent step's input.
 * @param spent What the run does with no replan left.
 * @returns The input for the agent step, or the jump.
 */
async function heardBefore<S extends z.infer<typeof Slotted>>(
  ports: CardPorts,
  context: LocalContext,
  state: S,
  spent: (heard: readonly HeardPart[]) => Promise<unknown>,
): Promise<Hearing> {
  const heard = await ports.hearParts(context);
  if (heard.length === 0) return ok(state);
  return ok(rejudged(state, heard) ?? (await spent(heard)));
}

/**
 * Ends a run with nothing built yet once it planned again as often as it may: declined with the parts' endings, on the card.
 * @param ports The ports.
 * @param context The hearing's context, whose transaction the comment joins.
 * @param state The state before the implementer.
 * @param heard The parts' endings.
 * @returns The jump to the end.
 */
async function declinedFor(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Slotted>,
  heard: readonly HeardPart[],
): Promise<Jump<'ended', z.infer<typeof Halt>>> {
  const said = heard.map(
    (part) => `the part in ${part.project} ended ${part.ending}: ${part.reason}`,
  );
  const reason = cutAtWord(said.join('; '), 1000);
  const found = problem(errors, 'error_flow_declined', { reason });
  return halted(ports, context, state, declinedText('plan', reason), found);
}

/**
 * Records a round with no reviewer, as review turned off does, so a change no replan is left for goes on to the verifier, which holds it for the parts.
 * @param state The checked state before the reviewer.
 * @returns The jump that records the round.
 */
function cleanRound(state: z.infer<typeof Reviewable>) {
  const { diff: _diff, delta: _delta, reask: _reask, ...verified } = state;
  return new Jump('round', {
    ...verified,
    findings: [],
    upheld: [],
    dropped: [],
    unreviewed: null,
  });
}

/**
 * Records the round with every finding set aside for the parts' endings, unbounced, so a change no replan is left for goes on to the verifier, which holds it for the parts.
 * @param state The state with the reviewer's findings.
 * @param heard The parts' endings.
 * @returns The jump that records the round.
 */
function droppedRound(state: z.infer<typeof Findings>, heard: readonly HeardPart[]) {
  const { reask: _reask, ...found } = state;
  const reason = cutAtWord(
    `Not judged: ${heard.map((part) => `the part in ${part.project} ended ${part.ending}`).join('; ')}.`,
    500,
  );
  const dropped = found.findings.map((finding) => ({ finding, reason }));
  return new Jump('round', { ...found, upheld: [], dropped, unreviewed: null });
}

/**
 * Hears what the run's parts told it after its pull request opened: the change is held for any part declined or covered, as partHeld says, and a held change pays for no CI repair or catch-up, but goes to ready, which keeps the pull request a draft; the verifier's second look goes on, with how every part stands.
 * @param ports The ports.
 * @param context The hearing's context, whose transaction takes the endings.
 * @param agent The agent step it comes before.
 * @param state The drafted state.
 * @returns The state for the agent step, or the jump to ready.
 */
async function afterDraft(
  ports: CardPorts,
  context: LocalContext,
  agent: 'ci-fix' | 'catch-up' | 'revet',
  state: z.infer<typeof Drafted>,
): Promise<z.infer<typeof Drafted> | Jump<'ready', z.infer<typeof Drafted>>> {
  const heard = await ports.hearParts(context);
  const read = heard.length === 0 ? state : await withOutcomes(ports, context, state);
  const next = { ...read, vetting: partHeld(read.vetting, read) };
  if (agent === 'revet' || next.vetting.partEndings === undefined) return next;
  const { ci } = next;
  const reason = ci.failing === null ? 'unverified' : 'real_failures';
  const checks = ci.failing === null ? [] : [ci.failing.check];
  const stopped =
    ci.stopped ?? (ci.ready === null || ci.failing !== null ? { reason, checks } : null);
  return new Jump('ready', { ...next, ci: { ...ci, failing: null, stopped } });
}
