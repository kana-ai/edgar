import { epoch } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { agentName } from '../../src/definitions/names';
import {
  dispose,
  factKey,
  type EffectivePolicy,
  type RunView,
} from '../../src/orchestrator/dispose';
import { Proposal } from '../../src/orchestrator/proposal';
import { gatesFor } from '../../src/policy/gates';

const commit = { kind: 'commit', repository: 'example/web', sha: 'a'.repeat(40) } as const;
const view: RunView = {
  stage: 'implement',
  epoch: epoch.parse(4),
  mode: 'interactive',
  tools: ['fs.read', 'fs.search'],
  agents: [agentName.parse('reviewer'), agentName.parse('helper')],
  dynamicAgents: [agentName.parse('helper')],
  delegations: 0,
};
const policy: EffectivePolicy = { gates: gatesFor([]), maxAgents: 2, maxDelegations: 3 };
const verified = new Map([[factKey(commit), { verified: true } as const]]);
const create = Proposal.parse({
  kind: 'create_agent',
  spec: { name: 'scout', description: 'Looks.', instructions: 'Look.', tools: ['fs.read'] },
});

const refused = [
  {
    name: 'an illegal stage move',
    view,
    proposal: Proposal.parse({ kind: 'advance', to: 'ready', reason: 'r', facts: [commit] }),
    code: 'error_transition_illegal',
  },
  {
    name: 'a proposal asked at an older epoch',
    view: { ...view, epoch: epoch.parse(5) },
    proposal: Proposal.parse({ kind: 'finish', outcome: 'nothing', facts: [] }),
    code: 'error_proposal_stale',
  },
  {
    name: 'an unverified fact',
    view,
    proposal: Proposal.parse({
      kind: 'finish',
      outcome: 'done',
      facts: [{ kind: 'check', checkRunId: '7' }],
    }),
    code: 'error_fact_unverified',
  },
  {
    name: 'a delegation over the limit',
    view: { ...view, delegations: 3 },
    proposal: Proposal.parse({
      kind: 'delegate',
      agent: 'reviewer',
      message: 'm',
      reply: 'verdict',
    }),
    code: 'error_limit_reached',
  },
  {
    name: 'an agent over the limit',
    view: { ...view, dynamicAgents: view.agents },
    proposal: create,
    code: 'error_limit_reached',
  },
  {
    name: 'an agent outside interactive mode',
    view: { ...view, mode: 'feeder_team' },
    proposal: create,
    code: 'error_agent_creation_denied',
  },
  {
    name: 'an agent with tools the proposer lacks',
    view: { ...view, tools: [] },
    proposal: create,
    code: 'error_agent_tools_exceeded',
  },
  {
    name: 'a delegation to an unknown agent',
    view,
    proposal: Proposal.parse({ kind: 'delegate', agent: 'nobody', message: 'm', reply: 'verdict' }),
    code: 'error_agent_unknown',
  },
  {
    name: 'retiring a permanent agent',
    view,
    proposal: Proposal.parse({ kind: 'retire_agent', agent: 'reviewer' }),
    code: 'error_agent_unknown',
  },
] as const;

describe('dispose', () => {
  test.each(refused)('refuses $name', ({ view: current, proposal, code }) => {
    const decision = dispose(current, { proposal, epoch: epoch.parse(4) }, policy, verified);
    expect(decision).toMatchObject({ ok: false, error: { code } });
  });

  test('accepts a legal move resting on verified facts, under the current epoch', () => {
    const proposal = Proposal.parse({
      kind: 'advance',
      to: 'verify',
      reason: 'Done.',
      facts: [commit],
    });
    expect(dispose(view, { proposal, epoch: view.epoch }, policy, verified)).toEqual({
      ok: true,
      value: { proposal, epoch: view.epoch },
    });
  });

  test('a proposal behind a gate a policy adds needs a person', () => {
    const gated = { ...policy, gates: gatesFor([{ name: 'careful', add: ['create_agent'] }]) };
    expect(dispose(view, { proposal: create, epoch: view.epoch }, gated, verified)).toMatchObject({
      ok: false,
      error: { code: 'error_gate_required' },
    });
    expect(dispose(view, { proposal: create, epoch: view.epoch }, policy, verified)).toMatchObject({
      ok: true,
    });
  });
});
