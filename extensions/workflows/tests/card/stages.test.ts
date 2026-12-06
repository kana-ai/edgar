import { describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import type { Workflow } from '@edgar/engine';
import { cardAnswer } from '../../src/conversation/answer';
import { cardRevise } from '../../src/conversation/revise';
import { stageLabel } from '../../src/card/stages';
import { windowFile, windowInvestigate } from '../../src/investigate/window';
import { pullReview } from '../../src/pull/workflow';
import { cardToPr } from '../../src/card/workflow';
import { ports, threadPorts, world } from '../shared/world';

/**
 * Builds every workflow the agents package defines, over fakes.
 * @returns The checked workflows.
 */
function workflows(): readonly Workflow[] {
  const state = world();
  const windows = {
    stored: async () => ok(undefined),
    logs: new Map(),
    incidents: async () => ok([]),
    filedToday: async () => ok(0),
    file: async () => ok(undefined),
  };
  const built = [
    cardToPr(ports(state)),
    cardRevise(threadPorts(state)),
    cardAnswer({
      ...threadPorts(state),
      silence: async () => true,
      reviewed: async () => ok(undefined),
    }),
    windowInvestigate(windows),
    windowFile(windows),
    pullReview(ports(state)),
  ];
  return built.flatMap((result) => (result.ok ? [result.value] : []));
}

describe('stageLabel', () => {
  test('labels every stage of every workflow, and no stage past its last', () => {
    const all = workflows();
    expect(all).toHaveLength(6);
    for (const workflow of all) {
      const last = Math.max(...workflow.steps.map((step) => step.stage));
      const labels = Array.from({ length: last + 1 }, (_, stage) =>
        stageLabel(workflow.name, stage),
      );
      expect({ workflow: workflow.name, missing: labels.includes(undefined) }).toEqual({
        workflow: workflow.name,
        missing: false,
      });
      expect(stageLabel(workflow.name, last + 1)).toBeUndefined();
    }
  });

  test('names card.to-pr stages and gives an unknown workflow none', () => {
    expect([stageLabel('card.to-pr', 0), stageLabel('card.to-pr', 8)]).toEqual([
      'Triage',
      'Merge and deploy',
    ]);
    expect(stageLabel('edgar.demo', 0)).toBeUndefined();
  });

  test('labels each card.to-pr stage gate, its approval and its approved step with the stage it guards', () => {
    const [card] = workflows();
    const gates = (card?.steps ?? [])
      .filter((step) => /^(stage|approve|approved)-/.test(step.name))
      .map((step) => [step.name, stageLabel('card.to-pr', step.stage)]);
    expect(gates).toEqual(
      ['triage', 'implement', 'review', 'bounce', 'vet'].flatMap((key) => {
        const label = {
          triage: 'Triage',
          implement: 'Implement',
          review: 'Review',
          bounce: 'Review',
          vet: 'Pull request',
        }[key];
        return key === 'triage'
          ? [[`stage-${key}`, label]]
          : ['stage', 'approve', 'approved'].map((prefix) => [`${prefix}-${key}`, label]);
      }),
    );
  });
});
