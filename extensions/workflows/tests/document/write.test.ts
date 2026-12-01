import type { Workflow } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { writePrompt } from '../../src/document/brief';
import { documentWrite } from '../../src/document/write';
import { base, drive, ports, world, type World } from '../shared/world';

const order = { prompt: 'Write the release notes of version 2.4 from the merged pull requests.' };

/**
 * Builds document.write over a world's fakes, with the writer's reply set.
 * @param state The world.
 * @param reply The writer's reply.
 * @returns The workflow.
 */
function flow(state: World, reply = '# Version 2.4\n\n- Faster sign-in'): Workflow {
  state.replies.write = reply;
  const built = documentWrite(ports(state));
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

describe('documentWrite', () => {
  test('writes from a read-only checkout of the default branch and keeps the reply as the document', async () => {
    const state = world();
    const driven = await drive(flow(state), state, order);
    expect(driven.failure).toBeUndefined();
    expect(driven.reached).toEqual(['heard', 'slot', 'write', 'written']);
    expect(state.log).toEqual(['forge:head:main', `slot:${base}`, 'agent:write']);
    expect(state.prompts[0]).toContain(order.prompt);
  });

  test('runs the agent the project names for the write stage', () => {
    const state = world();
    const write = flow(state).steps.find((step) => step.name === 'write');
    const ready = {
      input: order,
      project: {
        ...state.project,
        stages: { write: { agent: 'scribe', approval: 'none' as const, enabled: true } },
      },
      slot: { path: '/slot', base },
    };
    expect(write?.kind === 'agent' && write.task(ready).agent).toBe('scribe');
    expect(writePrompt(ready)).toContain('octo/example');
  });

  test('runs the writer variant the order names in place of the stage agent', async () => {
    const state = world();
    const workflow = flow(state);
    const driven = await drive(workflow, state, { ...order, agent: 'writer-opus' });
    expect(driven.failure).toBeUndefined();
    const write = workflow.steps.find((step) => step.name === 'write');
    const ready = write?.input.parse(state.stored.get('write'));
    expect(write?.kind === 'agent' && write.task(ready).agent).toBe('writer-opus');
  });

  test('stops when the default branch has no head', async () => {
    const state = world();
    state.heads.delete('main');
    const driven = await drive(flow(state), state, order);
    expect(driven.failure?.code).toBe('error_base_missing');
  });

  test('keeps the step shape edgard pins its writing runs to, so a worker claims them', () => {
    expect(flow(world()).fingerprint).toBe(
      '9dd9a8c92402fc6f9f22fb7e41222b8656a0f8ede509d9a812f4ed9396f9e3bd',
    );
  });
});
