import { err, ok, problem, type Epoch, type Problem, type Result } from '@edgar/core';
import {
  reservedPrefix,
  reservedPrefixes,
  type AgentName,
  type ToolName,
} from '../definitions/names';
import { errors } from '../error';
import type { PolicyGate } from '../policy/gates';
import type { RunMode } from '../policy/modes';
import type { FactRef, Proposal, StageName } from './proposal';

/** The stages each stage may move to; a failed check or review goes back to implement. */
export const stageMoves = {
  triage: ['plan'],
  plan: ['slot'],
  slot: ['implement'],
  implement: ['verify'],
  verify: ['review', 'implement'],
  review: ['draft_pr', 'implement'],
  draft_pr: ['ci'],
  ci: ['ready', 'implement'],
  ready: [],
} as const satisfies Record<StageName, readonly StageName[]>;

/** The read-only view of a run that a proposal is checked against, read under the run's epoch. */
export interface RunView {
  readonly stage: StageName;
  readonly epoch: Epoch;
  readonly mode: RunMode;
  readonly tools: readonly ToolName[];
  readonly agents: readonly AgentName[];
  readonly dynamicAgents: readonly AgentName[];
  readonly delegations: number;
}

/** The gates in force and the run's limits. */
export interface EffectivePolicy {
  readonly gates: ReadonlySet<PolicyGate>;
  readonly maxAgents: number;
  readonly maxDelegations: number;
}

/** What a deterministic checker found about one fact. */
export type FactVerdict =
  | { readonly verified: true }
  | { readonly verified: false; readonly why: string };

/** Fact verdicts by `factKey`; a fact with no verdict is unverified. */
export type FactVerdicts = ReadonlyMap<string, FactVerdict>;

/** A proposal and the epoch the run was at when it was asked for. */
export interface Submission {
  readonly proposal: Proposal;
  readonly epoch: Epoch;
}

/** A proposal the engine may apply, under the epoch it was checked at. */
export interface Accepted {
  readonly proposal: Proposal;
  readonly epoch: Epoch;
}

/** Why a proposal was refused, as a problem the model reads and acts on. */
export type ProposalRefusal = Problem;

const stages: Readonly<Record<StageName, readonly StageName[]>> = stageMoves;

/**
 * Names a fact the same way its checker does.
 * @param fact The fact.
 * @returns Its key.
 */
export function factKey(fact: FactRef): string {
  switch (fact.kind) {
    case 'commit':
      return `commit:${fact.repository}@${fact.sha}`;
    case 'check':
      return `check:${fact.checkRunId}`;
    case 'quote':
      return `quote:${fact.artifactId}#${fact.sha256}`;
    case 'memory':
      return `memory:${fact.id}`;
    default:
      fact satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Lists names for a message.
 * @param names The names.
 * @returns The names joined, or "none".
 */
function listed(names: readonly string[]): string {
  return names.length === 0 ? 'none' : names.join(', ');
}

/**
 * Checks a stage move against the table.
 * @param view The run.
 * @param to The stage proposed.
 * @returns The refusal, or undefined when the move is legal.
 */
function checkMove(view: RunView, to: StageName): ProposalRefusal | undefined {
  const allowed = stages[view.stage];
  if (allowed.includes(to)) return undefined;
  return problem(errors, 'error_transition_illegal', {
    from: view.stage,
    to,
    allowed: listed(allowed),
  });
}

/**
 * Checks a new dynamic agent: interactive runs only, a free name, within the limit, and no tool the proposer lacks.
 * @param view The run.
 * @param spec The new agent.
 * @param policy The run's limits.
 * @returns The refusal, or undefined when the agent may be created.
 */
function checkCreate(
  view: RunView,
  spec: Extract<Proposal, { kind: 'create_agent' }>['spec'],
  policy: EffectivePolicy,
): ProposalRefusal | undefined {
  const prefix = reservedPrefix(spec.name);
  const extra = spec.tools.filter((tool) => !view.tools.includes(tool));
  if (view.mode !== 'interactive')
    return problem(errors, 'error_agent_creation_denied', { mode: view.mode });
  if (prefix !== undefined) {
    return problem(errors, 'error_name_reserved', {
      name: spec.name,
      prefix,
      reserved: reservedPrefixes.join(' or '),
    });
  }
  if (view.agents.includes(spec.name))
    return problem(errors, 'error_agent_exists', { agent: spec.name });
  if (view.dynamicAgents.length >= policy.maxAgents) {
    return problem(errors, 'error_limit_reached', { limit: 'agents', max: policy.maxAgents });
  }
  if (extra.length > 0) {
    return problem(errors, 'error_agent_tools_exceeded', {
      tools: listed(extra),
      allowed: listed(view.tools),
    });
  }
  return undefined;
}

/**
 * Checks a delegation: a known agent, within the limit.
 * @param view The run.
 * @param agent The agent delegated to.
 * @param policy The run's limits.
 * @returns The refusal, or undefined when the delegation may happen.
 */
function checkDelegate(
  view: RunView,
  agent: AgentName,
  policy: EffectivePolicy,
): ProposalRefusal | undefined {
  if (!view.agents.includes(agent))
    return problem(errors, 'error_agent_unknown', { agent, known: listed(view.agents) });
  if (view.delegations >= policy.maxDelegations) {
    return problem(errors, 'error_limit_reached', {
      limit: 'delegations',
      max: policy.maxDelegations,
    });
  }
  return undefined;
}

/**
 * Checks what each kind of proposal needs from the run.
 * @param view The run.
 * @param proposal The proposal.
 * @param policy The run's limits.
 * @returns The refusal, or undefined when the run allows it.
 */
function checkKind(
  view: RunView,
  proposal: Proposal,
  policy: EffectivePolicy,
): ProposalRefusal | undefined {
  switch (proposal.kind) {
    case 'advance':
      return checkMove(view, proposal.to);
    case 'create_agent':
      return checkCreate(view, proposal.spec, policy);
    case 'delegate':
      return checkDelegate(view, proposal.agent, policy);
    case 'retire_agent':
      return view.dynamicAgents.includes(proposal.agent)
        ? undefined
        : problem(errors, 'error_agent_unknown', {
            agent: proposal.agent,
            known: listed(view.dynamicAgents),
          });
    case 'ask':
    case 'capture':
    case 'finish':
      return undefined;
    default:
      proposal satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Checks that every fact a proposal cites was verified.
 * @param proposal The proposal.
 * @param facts The verdicts.
 * @returns The refusal for the first unverified fact, or undefined.
 */
function checkFacts(proposal: Proposal, facts: FactVerdicts): ProposalRefusal | undefined {
  const cited = 'facts' in proposal ? proposal.facts : [];
  for (const fact of cited) {
    const verdict = facts.get(factKey(fact)) ?? { verified: false, why: 'no checker looked at it' };
    if (!verdict.verified)
      return problem(errors, 'error_fact_unverified', { fact: factKey(fact), why: verdict.why });
  }
  return undefined;
}

/**
 * Lists the gates a proposal passes through.
 * @param proposal The proposal.
 * @returns The gates.
 */
function gatesOf(proposal: Proposal): readonly PolicyGate[] {
  if (proposal.kind === 'advance' && proposal.to === 'draft_pr') return ['push_branch', 'open_pr'];
  if (proposal.kind === 'create_agent') return ['create_agent'];
  if (proposal.kind === 'capture' && proposal.scope === 'project') return ['project_memory_write'];
  return [];
}

/**
 * Decides a proposal: pure, from the run's view, the policy and the fact verdicts only.
 * @param view The run, read under its epoch.
 * @param submission The proposal and the epoch it was asked at.
 * @param policy The gates and limits in force.
 * @param facts The verdicts of the fact checkers.
 * @returns The accepted proposal, or the refusal the model reads.
 */
export function dispose(
  view: RunView,
  submission: Submission,
  policy: EffectivePolicy,
  facts: FactVerdicts,
): Result<Accepted, ProposalRefusal> {
  const { proposal } = submission;
  if (submission.epoch !== view.epoch) {
    return err(
      problem(errors, 'error_proposal_stale', { asked: submission.epoch, current: view.epoch }),
    );
  }
  const refusal = checkKind(view, proposal, policy) ?? checkFacts(proposal, facts);
  if (refusal !== undefined) return err(refusal);
  const gate = gatesOf(proposal).find((candidate) => policy.gates.has(candidate));
  if (gate !== undefined) return err(problem(errors, 'error_gate_required', { gate }));
  return ok({ proposal, epoch: view.epoch });
}
