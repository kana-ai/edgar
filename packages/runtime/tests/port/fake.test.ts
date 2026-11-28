import { agentName, err, ok, runId, sessionId, stepId, type SessionId } from '@edgar/core';
import { guardReachable } from '../../src/admission/client';
import { guardUnreachable } from '../../src/port/failure';
import type { Runtime, RuntimeEvent, SessionSpec, TurnInput } from '../../src/port/types';
import { buildPrefix } from '../../src/prompt/prefix';
import { conformance } from './conformance';

/**
 * Plays one scripted turn, checking the signal before each event.
 * @param input The turn input.
 * @param signal Ends the turn cancelled.
 * @returns The events.
 */
async function* fakeTurn(input: TurnInput, signal: AbortSignal): AsyncGenerator<RuntimeEvent> {
  const script: readonly RuntimeEvent[] = [
    { type: 'model.text', text: input.message },
    {
      type: 'usage',
      requestKey: 'request-1',
      usage: {
        model: 'fake',
        inputTokens: 3,
        outputTokens: 2,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        complete: true,
      },
    },
    { type: 'model.text', text: 'done' },
  ];
  yield* script.values().filter(() => !signal.aborted);
  yield { type: 'turn.ended', outcome: signal.aborted ? 'cancelled' : 'completed' };
}

/**
 * Builds the fake runtime: it checks the guard like a real adapter and records each process group it kills.
 * @param killed Where disposal records the session ids.
 * @returns The runtime.
 */
function fakeRuntime(killed: SessionId[]): Runtime {
  return {
    name: 'edgar',
    capabilities: { resume: false, preToolHook: true, osSandboxOnly: false },
    start: async (spec) =>
      (await guardReachable(spec.guardSocket))
        ? ok({
            id: spec.sessionId,
            turn: fakeTurn,
            [Symbol.asyncDispose]: () => {
              killed.push(spec.sessionId);
              return Promise.resolve();
            },
          })
        : err(guardUnreachable('fake', spec.sessionId, spec.guardSocket)),
  };
}

/**
 * Builds a session spec for the fake.
 * @param guardSocket The guard socket.
 * @returns The spec.
 */
function specFor(guardSocket: string): SessionSpec {
  return {
    sessionId: sessionId.parse(crypto.randomUUID()),
    runId: runId.parse(crypto.randomUUID()),
    stepId: stepId.parse(crypto.randomUUID()),
    parent: null,
    agent: { name: agentName.parse('assistant'), model: 'fake', definitionSha256: '0'.repeat(64) },
    access: 'read-only',
    prefix: buildPrefix({ instructions: 'Answer.', skills: [], tools: [], facts: {} }),
    tools: [],
    policy: { version: 1, rules: [] },
    slot: null,
    guardSocket,
    budget: { sessionCapMicroUsd: null, runCapMicroUsd: null },
    resume: false,
    deadline: new Date(Date.now() + 60_000),
  };
}

conformance('fake', () => {
  const killed: SessionId[] = [];
  return {
    runtime: fakeRuntime(killed),
    spec: specFor,
    input: { message: 'hello', context: '' },
    killed: () => killed,
  };
});
