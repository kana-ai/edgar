import { describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import type { Workflow } from '@edgar/engine';
import { cardAnswer } from '../../src/flows/answer';
import { cardRevise } from '../../src/flows/revise';
import { stageLabel } from '../../src/flows/stages';
import { windowInvestigate } from '../../src/flows/window';
import { cardToPr } from '../../src/flows/workflow';
import { ports, threadPorts, world } from './world';

/**
 * Builds every workflow the agents package defines, over fakes.
 * @returns The checked workflows.
 */
function workflows(): readonly Workflow[] {
  const state = world();
  const built = [
    cardToPr(ports(state)),
    cardRevise(threadPorts(state)),
    cardAnswer({ ...threadPorts(state), silence: async () => true }),
    windowInvestigate({
      stored: async () => ok(undefined),
      logs: new Map(),
      incidents: async () => ok([]),
      file: async () => ok(undefined),
    }),
  ];
  return built.flatMap((result) => (result.ok ? [result.value] : []));
}

describe('stageLabel', () => {
  test('labels every stage of every workflow, and no stage past its last', () => {
    const all = workflows();
    expect(all).toHaveLength(4);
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
    expect([stageLabel('card.to-pr', 0), stageLabel('card.to-pr', 8)]).toEqual(['Triage', 'Merge']);
    expect(stageLabel('edgar.demo', 0)).toBeUndefined();
  });
});
