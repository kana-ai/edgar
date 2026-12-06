import { err, ok, type Forge } from '@edgar/core';
import type { Workflow } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { cardToPr } from '../../src/card/workflow';
import type { CardPorts } from '../../src/shared/ports';
import { Asking } from '../../src/shared/state';
import { drive, moves, ports, unexpected, world, type World } from '../shared/world';

/**
 * A scanner finding on a team's card, as a run carries it.
 * @param id The finding's upstream id.
 * @returns The card.
 */
function findingItem(id: string) {
  return {
    upstreamId: id,
    version: '1',
    authorId: 'scanner',
    title: `Finding ${id}`,
    body: 'The query takes outside text.',
    labels: [],
    url: `https://example.com/${id}`,
    state: 'open',
    findings: [`scanner/${id}`],
  };
}

const finding = { trust: 'team', item: findingItem('octo/example#12') };
const note = 'Every caller passes a constant, so no outside text reaches the query';
const line = {
  repository: 'octo/example',
  path: 'src/build/image.go',
  quote: 'return push(image)',
};
const close = { note, reason: 'inaccurate', proof: [line] };

/**
 * Builds the card workflow over the world's ports, changed as a test needs.
 * @param state The world.
 * @param change Changes the ports.
 * @returns The workflow.
 */
function flow(state: World, change: (built: CardPorts) => CardPorts = (built) => built): Workflow {
  const built = cardToPr(change(ports(state)));
  if (!built.ok) throw new Error(built.error.code);
  return built.value;
}

/**
 * A world whose mount closes findings and whose triage proposes a close, citing no fact.
 * @param proposed The close triage proposes.
 * @param facts The facts triage cites.
 * @returns The world.
 */
function proposing(proposed: unknown = close, facts: readonly unknown[] = []): World {
  const state = world();
  state.closable = true;
  state.replies.triage = JSON.stringify({
    decision: 'person',
    reason: 'I followed the four callers. Each one passes a constant.',
    facts,
    close: proposed,
  });
  return state;
}

/**
 * A world whose triage works the card and whose planner declines it, with a close when given.
 * @param proposed The close the planner proposes, if any.
 * @returns The world.
 */
function declining(proposed?: unknown): World {
  const state = world();
  state.closable = true;
  state.replies.plan = JSON.stringify({
    decline: 'No code change is needed: every caller passes a constant.',
    ...(proposed === undefined ? {} : { close: proposed }),
  });
  return state;
}

/**
 * A forge over the world that cannot read files.
 * @param built The world's ports.
 * @returns The ports with that forge.
 */
function withoutFileText(built: CardPorts): CardPorts {
  const forge = built.forges.get('github');
  if (forge === undefined) throw new Error('the world has no forge');
  const { fileText: _fileText, ...rest } = forge;
  const without: Forge = rest;
  return { ...built, forges: new Map([['github', without]]) };
}

/**
 * Expects the run to have closed nothing and handed the card to a person, as triage's "person" does without a close.
 * @param state The world.
 * @param driven The driven run.
 * @param driven.cancelled Why the run ended.
 */
function expectDeclined(state: World, driven: { readonly cancelled?: { readonly code: string } }) {
  expect(driven.cancelled?.code).toBe('error_flow_declined');
  expect(state.silenced).toEqual([]);
  expect(state.decided).toEqual([]);
  expect(state.notified.map((entry) => entry.key)).toEqual(['declined']);
  expect(moves(state).at(-1)).toBe('waiting:requester');
}

describe("triage's close", () => {
  test('closes the finding on proof lines alone, with no commit cited, ends the run done and asks nobody', async () => {
    const state = proposing();
    const driven = await drive(flow(state), state, finding);
    expect(driven.cancelled?.code).toBe('error_flow_decided');
    expect(state.silenced).toEqual([{ note, reason: 'inaccurate' }]);
    expect(state.asked).toEqual([]);
    expect(state.notified).toEqual([]);
    expect(state.log).toContain('forge:fileText:octo/example:src/build/image.go');
    expect(moves(state).at(-1)).toBe('done');
  });

  test('a proof quote the file does not hold declines the card to a person and closes nothing', async () => {
    const state = proposing();
    state.fileRead = ok('func other() {}\n');
    expectDeclined(state, await drive(flow(state), state, finding));
  });

  test.each([
    ['the forge is out', err({ ...unexpected, kind: 'unavailable', retry: 'temporary' } as const)],
    ['the forge refuses the file', err({ ...unexpected, kind: 'rejected' } as const)],
    ['the file is missing', ok(undefined)],
  ])('closes nothing when %s, failing closed', async (_case, read) => {
    const state = proposing();
    state.fileRead = read;
    expectDeclined(state, await drive(flow(state), state, finding));
  });

  test('closes nothing when the forge cannot read files', async () => {
    const state = proposing();
    expectDeclined(state, await drive(flow(state, withoutFileText), state, finding));
  });

  test.each([
    ['a line from another repository', { ...close, proof: [{ ...line, repository: 'octo/web' }] }],
    ['a line whose quote is too short', { ...close, proof: [{ ...line, quote: 'push(image)' }] }],
    [
      'one line of two that does not hold',
      { ...close, proof: [line, { ...line, quote: 'x'.repeat(20) }] },
    ],
    [
      'six lines, past the most a close names',
      { ...close, proof: Array.from({ length: 6 }, () => line) },
    ],
    ['no proof lines', { note, reason: 'inaccurate', proof: [] }],
    ['a close with no proof, as before', { note, reason: 'inaccurate' }],
  ])('closes nothing with %s', async (_case, proposed) => {
    const state = proposing(proposed);
    expectDeclined(state, await drive(flow(state), state, finding));
  });

  test.each([
    ['a memory', { kind: 'memory', id: '0b9f7e2a-4c1d-4e8a-9f3b-2d6c8a1e5f70' }],
    [
      'a quote of an artifact',
      { kind: 'quote', artifactId: '5c2e8f1a-7b3d-4a9e-8c6f-1e4d7b2a9c30', sha256: 'a'.repeat(64) },
    ],
  ])('closes nothing when it cites only %s and gives no proof lines', async (_case, fact) => {
    const state = proposing({ note, reason: 'unused' }, [fact]);
    expectDeclined(state, await drive(flow(state), state, finding));
  });

  test('closes nothing when a commit it cites is not on the default branch, though its proof held', async () => {
    const commit = { kind: 'commit', repository: 'octo/example', sha: 'f'.repeat(40) };
    const state = proposing(close, [commit]);
    expectDeclined(state, await drive(flow(state), state, finding));
  });

  test('never closes a risk someone must accept, even with proof lines that hold', async () => {
    const state = proposing({ ...close, reason: 'accepted' });
    expectDeclined(state, await drive(flow(state), state, finding));
  });

  test('closes a batch of one finding and three more at once, telling and moving every card to done', async () => {
    const riders = ['octo/example#13', 'octo/example#14', 'octo/example#15'];
    const state = proposing();
    const driven = await drive(flow(state), state, {
      ...finding,
      riders: riders.map(findingItem),
    });
    expect(driven.cancelled?.code).toBe('error_flow_decided');
    expect(state.silenced).toEqual([{ note, reason: 'inaccurate' }]);
    const done = state.owed.filter((write) => write.slot === 'status' && write.desired === 'done');
    expect(done.map((write) => String(write.target))).toEqual(['octo/example#12', ...riders]);
    const ended = state.owed.filter((write) => write.slot.startsWith('comment:ended:'));
    expect(ended.map((write) => String(write.target))).toEqual(['octo/example#12', ...riders]);
  });

  test('a run waiting at the close question with a close stored before proofs still closes once answered', async () => {
    const seen = proposing();
    await drive(flow(seen), seen, finding);
    const stored = Asking.parse(seen.stored.get('ask'));
    const { proof: _proof, ...older } = stored.close ?? close;
    const state = proposing();
    state.answers.push({ answer: 'close' });
    const driven = await drive(flow(state), state, { ...stored, close: older }, 'ask');
    expect(driven.cancelled?.code).toBe('error_flow_decided');
    expect(state.silenced).toEqual([{ note, reason: 'inaccurate' }]);
  });
});

describe("the planner's close", () => {
  test('a decline with a close whose proof held closes the finding and ends the run done', async () => {
    const state = declining(close);
    const driven = await drive(flow(state), state, finding);
    expect(driven.reached.slice(-3)).toEqual(['plan-confirmed', 'planned', 'ended']);
    expect(driven.cancelled?.code).toBe('error_flow_decided');
    expect(state.silenced).toEqual([{ note, reason: 'inaccurate' }]);
    expect(moves(state).at(-1)).toBe('done');
  });

  test.each([
    ['no close', undefined],
    [
      'a close whose quote the file does not hold',
      { ...close, proof: [{ ...line, quote: 'x'.repeat(20) }] },
    ],
    ['a risk someone must accept', { ...close, reason: 'accepted' }],
  ])('a decline with %s ends declined as before and closes nothing', async (_case, proposed) => {
    const state = declining(proposed);
    const driven = await drive(flow(state), state, finding);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.silenced).toEqual([]);
    expect(moves(state).at(-1)).toBe('done');
  });

  test("closes nothing on an outside author's card or from a mount that cannot close findings", async () => {
    for (const [input, closable] of [
      [{ ...finding, trust: 'outside' }, true],
      [finding, false],
    ] as const) {
      const state = declining(close);
      state.closable = closable;
      const driven = await drive(flow(state), state, input);
      expect(driven.cancelled?.code).not.toBe('error_flow_decided');
      expect(state.silenced).toEqual([]);
    }
  });

  test('closes nothing when the forge is out', async () => {
    const state = declining(close);
    state.fileRead = err({ ...unexpected, kind: 'unavailable', retry: 'temporary' } as const);
    const driven = await drive(flow(state), state, finding);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.silenced).toEqual([]);
  });

  test('is told how to propose a close on a finding, and not on a card that is no finding', async () => {
    const told = declining();
    await drive(flow(told), told, finding);
    const plain = declining();
    await drive(flow(plain), plain, { ...finding, item: { ...finding.item, findings: [] } });
    expect(
      told.prompts.find((prompt) => prompt.includes('{"decline": string, "close"')),
    ).toBeDefined();
    expect(plain.prompts.some((prompt) => prompt.includes('"close": {'))).toBe(false);
  });
});

describe('a risk to tolerate', () => {
  const tolerable = {
    note: 'The vulnerable parser is never loaded',
    reason: 'tolerable',
    proof: [line],
  };

  /**
   * A finding with the facts its scanner gave.
   * @param id The finding's upstream id.
   * @param facts Whether a fix exists and whether the owner accepted its risk.
   * @returns The card.
   */
  function scanned(
    id: string,
    facts: { readonly fixable?: boolean; readonly riskAccepted?: true },
  ) {
    return { ...findingItem(id), ...facts };
  }

  /**
   * A world whose mount closes findings and tolerates risk, and whose triage proposes a close.
   * @param proposed The close triage proposes.
   * @returns The world.
   */
  function tolerating(proposed: unknown = tolerable): World {
    const state = proposing(proposed);
    state.tolerates = true;
    return state;
  }

  test('closes a finding with no fix whose quoted code is never reached, as an accepted risk to the scanner', async () => {
    const state = tolerating();
    const input = { ...finding, item: scanned('octo/example#12', { fixable: false }) };
    const driven = await drive(flow(state), state, input);
    expect(driven.cancelled?.code).toBe('error_flow_decided');
    expect(state.silenced).toEqual([{ note: tolerable.note, reason: 'accepted' }]);
    expect(moves(state).at(-1)).toBe('done');
  });

  test.each([
    ['a fix exists', { fixable: true }],
    ['the scanner does not say whether a fix exists', {}],
    ['a fix exists, though the owner accepted the advisory', { fixable: true, riskAccepted: true }],
  ] as const)(
    'closes nothing when %s, and the run goes on as without a close',
    async (_case, facts) => {
      const state = tolerating();
      const input = { ...finding, item: scanned('octo/example#12', facts) };
      expectDeclined(state, await drive(flow(state), state, input));
    },
  );

  test('closes nothing on a scanner that does not tolerate risk, so its risks stay with a person', async () => {
    const state = proposing(tolerable);
    const input = { ...finding, item: scanned('octo/example#12', { fixable: false }) };
    expectDeclined(state, await drive(flow(state), state, input));
  });

  test('closes an accepted advisory with no fix without proof lines, and an unaccepted one only with them', async () => {
    const bare = { ...tolerable, proof: [] };
    const accepted = tolerating(bare);
    const listed = { fixable: false, riskAccepted: true } as const;
    await drive(flow(accepted), accepted, { ...finding, item: scanned('octo/example#12', listed) });
    expect(accepted.silenced).toEqual([{ note: tolerable.note, reason: 'accepted' }]);
    const unlisted = tolerating(bare);
    const input = { ...finding, item: scanned('octo/example#12', { fixable: false }) };
    expectDeclined(unlisted, await drive(flow(unlisted), unlisted, input));
  });

  test('needs proof lines for a batch unless the owner accepted every finding it carries', async () => {
    const bare = { ...tolerable, proof: [] };
    const state = tolerating(bare);
    const input = {
      ...finding,
      item: scanned('octo/example#12', { fixable: false, riskAccepted: true }),
      riders: [scanned('octo/example#13', { fixable: false })],
    };
    expectDeclined(state, await drive(flow(state), state, input));
  });

  test('tells triage of a risk to tolerate only when no finding of the card has a fix', async () => {
    const told = tolerating();
    await drive(flow(told), told, {
      ...finding,
      item: scanned('octo/example#12', { fixable: false }),
    });
    const fixable = tolerating();
    await drive(flow(fixable), fixable, {
      ...finding,
      item: scanned('octo/example#12', { fixable: true }),
    });
    expect(told.prompts[0]).toContain('"reason": "inaccurate" | "unused" | "tolerable"');
    expect(fixable.prompts[0]).toContain('"reason": "inaccurate" | "unused",');
    expect(fixable.prompts[0]).not.toContain('"tolerable"');
  });
});
