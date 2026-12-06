import { err, ok, type Forge } from '@edgar/core';
import type { Workflow } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { cardToPr } from '../../src/card/workflow';
import type { CardPorts } from '../../src/shared/ports';
import { Asking, Seen } from '../../src/shared/state';
import { drive, moves, ports, unexpected, world, type Driven, type World } from '../shared/world';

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
    places: ['src/build/image.go'],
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
 * Expects triage to have been sent back once about its close, and the card then worked, with nothing closed and nobody asked.
 * @param state The world.
 * @param driven The driven run.
 */
function expectWorked(state: World, driven: Driven) {
  expect(state.log.filter((entry) => entry === 'agent:triage')).toHaveLength(2);
  expect(state.prompts[1]).toContain('- close: ');
  expect(driven.reached).toContain('plan');
  expect(state.silenced).toEqual([]);
  expect(state.asked).toEqual([]);
  expect(state.notified.some((entry) => entry.key === 'declined')).toBe(false);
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

  test('a proof quote the file does not hold goes back to triage once, then the card is worked, closing nothing', async () => {
    const state = proposing();
    state.fileRead = ok('func other() {}\n');
    expectWorked(state, await drive(flow(state), state, finding));
  });

  test.each([
    ['the forge is down for good', err({ ...unexpected, kind: 'unavailable' } as const)],
    ['the forge refuses the file', err({ ...unexpected, kind: 'rejected' } as const)],
    ['the file is missing', ok(undefined)],
  ])('closes nothing when %s, failing closed', async (_case, read) => {
    const state = proposing();
    state.fileRead = read;
    expectWorked(state, await drive(flow(state), state, finding));
  });

  test("tries triage's check again when the forge may come back, never sending triage back for an outage", async () => {
    const state = proposing();
    state.fileOutages = 1;
    const driven = await drive(flow(state), state, finding);
    expect(driven.cancelled?.code).toBe('error_flow_decided');
    expect(state.log.filter((entry) => entry === 'agent:triage')).toHaveLength(1);
    const out = proposing();
    out.fileOutages = 10;
    const failed = await drive(flow(out), out, finding);
    expect(failed.failure?.retry).toBe('temporary');
    expect(out.log.filter((entry) => entry === 'agent:triage')).toHaveLength(1);
    expect(out.silenced).toEqual([]);
  });

  test('closes nothing when the forge cannot read files', async () => {
    const state = proposing();
    expectWorked(state, await drive(flow(state, withoutFileText), state, finding));
  });

  test.each([
    ['a line from another repository', { ...close, proof: [{ ...line, repository: 'octo/web' }] }],
    ['a line whose quote is too short', { ...close, proof: [{ ...line, quote: 'push(image)' }] }],
    [
      'one line of two that does not hold',
      { ...close, proof: [line, { ...line, quote: 'x'.repeat(20) }] },
    ],
    ['no proof lines', { note, reason: 'inaccurate', proof: [] }],
    ['a close with no proof, as before', { note, reason: 'inaccurate' }],
  ])('closes nothing with %s', async (_case, proposed) => {
    const state = proposing(proposed);
    expectWorked(state, await drive(flow(state), state, finding));
  });

  test.each([
    ['a memory', { kind: 'memory', id: '0b9f7e2a-4c1d-4e8a-9f3b-2d6c8a1e5f70' }],
    [
      'a quote of an artifact',
      { kind: 'quote', artifactId: '5c2e8f1a-7b3d-4a9e-8c6f-1e4d7b2a9c30', sha256: 'a'.repeat(64) },
    ],
  ])('closes nothing when it cites only %s and gives no proof lines', async (_case, fact) => {
    const state = proposing({ note, reason: 'unused' }, [fact]);
    expectWorked(state, await drive(flow(state), state, finding));
  });

  test('closes nothing when a commit it cites is not on the default branch, though its proof held', async () => {
    const commit = { kind: 'commit', repository: 'octo/example', sha: 'f'.repeat(40) };
    const state = proposing(close, [commit]);
    expectWorked(state, await drive(flow(state), state, finding));
  });

  test('reads six proof lines as no close at all, so triage hears what "person" is for once, and a second such reply is worked', async () => {
    const state = proposing({ ...close, proof: Array.from({ length: 6 }, () => line) });
    const driven = await drive(flow(state), state, finding);
    expect(state.prompts[1]).toContain('only for an act Edgar cannot do');
    expect(driven.reached).toContain('plan');
    expect(state.silenced).toEqual([]);
  });

  test('never closes a risk someone must accept, even with proof lines that hold, and works the card', async () => {
    const state = proposing({ ...close, reason: 'accepted' });
    const driven = await drive(flow(state), state, finding);
    expect(state.silenced).toEqual([]);
    expect(driven.reached).toContain('plan');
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
  ])(
    'a decline with %s goes back to the planner once, and a second ends declined with the blocker it named, never done',
    async (_case, proposed) => {
      const state = declining(proposed);
      const driven = await drive(flow(state), state, finding);
      expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
      expect(state.prompts.at(-1)).toContain('Edgar did not take your decline');
      expect(driven.cancelled?.code).toBe('error_flow_declined');
      expect(state.silenced).toEqual([]);
      expect(moves(state).at(-1)).toBe('waiting:requester');
      const said = state.owed.map((write) => write.desired).join('\n');
      expect(said).toContain('What stopped me: No code change is needed');
      expect(said).not.toContain('accept');
      expect(moves(state)).not.toContain('done');
      expect(state.notified).toEqual([]);
    },
  );

  test('a decline of a finding with a fixed version goes back to the planner with the upgrade to plan', async () => {
    const state = declining();
    const input = { ...finding, item: { ...finding.item, fixable: true } };
    await drive(flow(state), state, input);
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
    expect(state.prompts.at(-1)).toContain('plan the upgrade to the fixed release');
  });

  test('a decline that cites a commit on the default branch ends done as before, and one not there goes back', async () => {
    const sha = 'd'.repeat(40);
    const fact = { kind: 'commit', repository: 'octo/example', sha };
    const fixed = world();
    fixed.onMain.add(sha);
    fixed.replies.plan = JSON.stringify({ decline: 'Already fixed.', facts: [fact] });
    const driven = await drive(flow(fixed), fixed, finding);
    expect(fixed.log.filter((entry) => entry === 'agent:plan')).toHaveLength(1);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(moves(fixed).at(-1)).toBe('done');
    const unfixed = world();
    unfixed.replies.plan = JSON.stringify({ decline: 'Already fixed.', facts: [fact] });
    await drive(flow(unfixed), unfixed, finding);
    expect(unfixed.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
  });

  test('a fix merged but not yet deployed declines citing its commit and ends done, never a wait, since a deploy is an event and not a clock time', async () => {
    const sha = 'c'.repeat(40);
    const fixed = world();
    fixed.onMain.add(sha);
    const fact = { kind: 'commit', repository: 'octo/example', sha };
    fixed.replies.plan = JSON.stringify({
      decline: 'Merged, waiting on the deploy.',
      facts: [fact],
    });
    const driven = await drive(flow(fixed), fixed, finding);
    expect(driven.reached).not.toContain('plan-wait');
    expect(moves(fixed).at(-1)).toBe('done');
    const plan = fixed.prompts.find((prompt) => prompt.includes('Plan the change.')) ?? '';
    expect(plan).toContain('a fix already on the default branch still declines citing its commit');
  });

  test('a decline citing a commit on the default branch ends already fixed even when a fix exists, never with a person', async () => {
    const sha = 'e'.repeat(40);
    const fixed = world();
    fixed.onMain.add(sha);
    const fact = { kind: 'commit', repository: 'octo/example', sha };
    fixed.replies.plan = JSON.stringify({ decline: 'The upgrade already landed.', facts: [fact] });
    const input = { ...finding, item: { ...finding.item, fixable: true } };
    await drive(flow(fixed), fixed, input);
    expect(fixed.log.filter((entry) => entry === 'agent:plan')).toHaveLength(1);
    expect(moves(fixed).at(-1)).toBe('done');
    expect(fixed.notified).toEqual([]);
  });

  test('a decline whose close cites a commit not on the default branch closes nothing, as triage refuses it', async () => {
    const state = world();
    state.closable = true;
    const fact = { kind: 'commit', repository: 'octo/example', sha: 'f'.repeat(40) };
    state.replies.plan = JSON.stringify({ decline: 'Already fixed.', close, facts: [fact] });
    await drive(flow(state), state, finding);
    expect(state.silenced).toEqual([]);
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
  });

  test('a decline that says the code is elsewhere gets the move ask, never the unproven-decline text, when no project can take the card', async () => {
    const state = world();
    state.closable = true;
    state.replies.plan = JSON.stringify({
      decline: 'The code is in another repository.',
      elsewhere: true,
    });
    await drive(flow(state), state, finding);
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
    expect(state.prompts.at(-1)).toContain(
      'A card goes to another project only by a move with a proof',
    );
    expect(state.prompts.at(-1)).not.toContain('A scanner finding is declined only with');
  });

  test("a decline of a card that is no finding, or an outside author's finding, ends done as before", async () => {
    for (const input of [
      { ...finding, item: { ...finding.item, findings: [] } },
      { ...finding, trust: 'outside' },
    ]) {
      const state = declining();
      await drive(flow(state), state, input);
      expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(1);
    }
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

  test('tries the step again when the forge may come back, and closes once it reads', async () => {
    const state = declining(close);
    state.fileOutages = 1;
    const driven = await drive(flow(state), state, finding);
    expect(driven.cancelled?.code).toBe('error_flow_decided');
    expect(state.silenced).toEqual([{ note, reason: 'inaccurate' }]);
  });

  test('fails the step for a retry, closing and declining nothing, while the forge stays out', async () => {
    const state = declining(close);
    state.fileOutages = 10;
    const driven = await drive(flow(state), state, finding);
    expect(driven.failure?.retry).toBe('temporary');
    expect(driven.cancelled).toBeUndefined();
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

describe('the places a finding names', () => {
  test('says on the card which lines the close rests on', async () => {
    const state = proposing();
    await drive(flow(state), state, finding);
    const said = state.owed.filter((write) => write.desired.includes('I asked the scanner'));
    expect(said.at(-1)?.desired).toContain('src/build/image.go');
    expect(said.at(-1)?.desired).toContain('return push(image)');
  });

  test('closes nothing when no proof line is in a place the finding names: triage hears where once, then the card is worked', async () => {
    const state = proposing();
    const input = { ...finding, item: { ...finding.item, places: ['web/package.json'] } };
    expectWorked(state, await drive(flow(state), state, input));
    expect(state.prompts[1]).toContain('quote code in each of web/package.json');
  });

  test('closes a code finding only on a quote in the file it flags, never in a file beside it', async () => {
    const state = proposing();
    const input = { ...finding, item: { ...finding.item, places: ['src/build/push.go'] } };
    expectWorked(state, await drive(flow(state), state, input));
  });

  test('closes a lockfile finding on a quote in the manifest beside it, and on nothing else beside it', async () => {
    const manifest = {
      repository: 'octo/example',
      path: 'web/package.json',
      quote: '"lodash": "4.17.21"',
    };
    const taken = proposing({ ...close, proof: [manifest] });
    taken.fileRead = ok('{\n  "dependencies": { "lodash": "4.17.21" }\n}\n');
    const lockfile = { ...finding, item: { ...finding.item, places: ['web/yarn.lock'] } };
    const driven = await drive(flow(taken), taken, lockfile);
    expect(driven.cancelled?.code).toBe('error_flow_decided');
    const code = { ...manifest, path: 'web/src/index.ts' };
    const refused = proposing({ ...close, proof: [code] });
    refused.fileRead = ok('import lodash from "lodash";\n"lodash": "4.17.21"\n');
    expectWorked(refused, await drive(flow(refused), refused, lockfile));
  });

  test('closes a finding only when its lines quote every place it names, since its scanner ignores them all at once', async () => {
    const state = proposing();
    const places = ['src/build/image.go', 'web/package.json'];
    const input = { ...finding, item: { ...finding.item, places } };
    expectWorked(state, await drive(flow(state), state, input));
  });

  test('closes nothing for a finding that names no place, as one stored before places were kept', async () => {
    const { places: _places, ...bare } = finding.item;
    const state = proposing();
    expectWorked(state, await drive(flow(state), state, { ...finding, item: bare }));
    expect(state.prompts[1]).toContain('names no file Edgar can check');
  });

  test('closes only the findings of a batch whose own places its lines quote, says so on the card, and works the others', async () => {
    const state = proposing();
    const rider = { ...findingItem('octo/example#13'), places: ['web/package.json'] };
    const driven = await drive(flow(state), state, { ...finding, riders: [rider] });
    expect(state.silenced.map((entry) => entry.only?.map(String))).toEqual([['octo/example#12']]);
    expect(driven.reached).toContain('plan');
    expect(state.log.filter((entry) => entry === 'agent:triage')).toHaveLength(1);
    expect(
      state.owed.some((write) => write.desired.includes('I am working on the other findings')),
    ).toBe(true);
    expect(
      state.prompts.find((prompt) => prompt.includes('Edgar closed octo/example#12')),
    ).toBeDefined();
  });

  test("closes every finding of a batch whose lines quote each one's own places", async () => {
    const state = proposing();
    const rider = findingItem('octo/example#13');
    const driven = await drive(flow(state), state, { ...finding, riders: [rider] });
    expect(driven.cancelled?.code).toBe('error_flow_decided');
    expect(state.silenced).toEqual([{ note, reason: 'inaccurate' }]);
  });
});

describe('what triage and the planner are told of a scanner finding', () => {
  test('never to record a justification or accept its risk, and how to fix a bundled copy or wait for a merged fix', async () => {
    const state = declining();
    await drive(flow(state), state, finding);
    const [triage = '', plan = ''] = state.prompts;
    expect(triage).not.toContain('recording a justification');
    expect(plan).not.toContain('a risk only a person may accept');
    for (const prompt of [triage, plan]) {
      expect(prompt).toContain('take a build-only tool out of the runtime artifact');
      expect(prompt).toContain('cite its commit and wait for the build or deploy that carries it');
    }
  });

  test('keeps the words it had for a card that is no finding', async () => {
    const state = world();
    state.replies.plan = JSON.stringify({ decline: 'No change is needed.' });
    await drive(flow(state), state, { ...finding, item: { ...finding.item, findings: [] } });
    const [triage = '', plan = ''] = state.prompts;
    expect(triage).toContain('recording a justification');
    expect(plan).toContain('a risk only a person may accept');
    expect(triage).not.toContain('take a build-only tool out of the runtime artifact');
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
   * @param facts Whether a fix exists.
   * @returns The card.
   */
  function scanned(id: string, facts: { readonly fixable?: boolean }) {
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
  ] as const)(
    'closes nothing when %s, and the run goes on as without a close',
    async (_case, facts) => {
      const state = tolerating();
      const input = { ...finding, item: scanned('octo/example#12', facts) };
      expectWorked(state, await drive(flow(state), state, input));
    },
  );

  test('closes nothing on a scanner that does not tolerate risk: triage hears why once, then the card is worked', async () => {
    const state = proposing(tolerable);
    const input = { ...finding, item: scanned('octo/example#12', { fixable: false }) };
    expectWorked(state, await drive(flow(state), state, input));
  });

  test('needs proof lines for a risk to tolerate, which no list spares', async () => {
    const state = tolerating({ ...tolerable, proof: [] });
    const input = { ...finding, item: scanned('octo/example#12', { fixable: false }) };
    expectWorked(state, await drive(flow(state), state, input));
  });

  test.each(['inaccurate', 'unused'] as const)(
    'closes nothing as %s when a finding the card carries has a fixed version, though its proof holds: triage hears why once, then the card is worked',
    async (reason) => {
      const state = proposing({ ...close, reason });
      const input = {
        ...finding,
        riders: [scanned('octo/example#13', { fixable: true })],
      };
      expectWorked(state, await drive(flow(state), state, input));
      expect(state.prompts[1]).toContain('upgrade to the fixed release');
    },
  );

  test('tells triage a finding with a fixed version is never closed, and offers no close', async () => {
    const state = proposing();
    await drive(flow(state), state, {
      ...finding,
      item: scanned('octo/example#12', { fixable: true }),
    });
    expect(state.prompts[0]).toContain(
      'Edgar never closes it, accepts its risk or asks a person to',
    );
    expect(state.prompts[0]).not.toContain('"close": {');
  });

  test('tells triage of a risk to tolerate only when the scanner says no finding of the card has a fix', async () => {
    const told = tolerating();
    await drive(flow(told), told, {
      ...finding,
      item: scanned('octo/example#12', { fixable: false }),
    });
    const fixable = tolerating();
    await drive(flow(fixable), fixable, { ...finding, item: scanned('octo/example#12', {}) });
    expect(told.prompts[0]).toContain('"reason": "inaccurate" | "unused" | "tolerable"');
    expect(fixable.prompts[0]).toContain('"reason": "inaccurate" | "unused",');
    expect(fixable.prompts[0]).not.toContain('"tolerable"');
  });
});

describe('a "person" on a scanner finding', () => {
  const reason = 'I traced each caller, and none lets outside text reach the query.';

  /**
   * A world whose mount closes findings, and whose triage replies in turn with each reply given, the last one from then on.
   * @param replies Triage's replies, in order.
   * @returns The world.
   */
  function replying(...replies: readonly object[]): World {
    const state = world();
    state.closable = true;
    const texts = replies.map((reply) => JSON.stringify(reply));
    state.replies.triage = texts[0] ?? '';
    state.effects['triage'] = texts.map((text) => (current: World) => {
      current.replies.triage = text;
    });
    return state;
  }

  /**
   * Counts how many times triage ran.
   * @param state The world.
   * @returns The count.
   */
  function triages(state: World): number {
    return state.log.filter((entry) => entry === 'agent:triage').length;
  }

  const bareClose = {
    decision: 'person',
    reason,
    facts: [],
    close: { note, reason: 'inaccurate' },
  };
  const provenClose = { ...bareClose, close };
  const prose = { decision: 'person', reason, facts: [], ask: 'Close it in Aikido.' };
  const risk = { ...prose, ask: 'Record the accepted risk in the scanner.', needs: 'risk' };
  const setting = { ...prose, ask: 'Turn on the scan in the console.', needs: 'access' };

  test('a close with no proof lines, as triage gave it in production, goes back once and is closed when the second reply proves it', async () => {
    const state = replying(bareClose, provenClose);
    const driven = await drive(flow(state), state, finding);
    expect(triages(state)).toBe(2);
    expect(state.prompts[1]).toContain('The close names no proof lines');
    expect(driven.cancelled?.code).toBe('error_flow_decided');
    expect(state.silenced).toEqual([{ note, reason: 'inaccurate' }]);
    expect(state.notified).toEqual([]);
  });

  test('a close still unproven on the second reply works the card, and nobody is asked', async () => {
    const state = replying(bareClose, bareClose);
    expectWorked(state, await drive(flow(state), state, finding));
    expect(JSON.stringify(state.stored.get('plan'))).toContain('Edgar could not take it');
  });

  test('a "person" in prose with no close goes back once with what "person" is for, and is closed when the second reply proves it', async () => {
    const state = replying(prose, provenClose);
    const driven = await drive(flow(state), state, finding);
    expect(triages(state)).toBe(2);
    expect(state.prompts[1]).toContain('only for an act Edgar cannot do');
    expect(driven.cancelled?.code).toBe('error_flow_decided');
    expect(state.silenced).toEqual([{ note, reason: 'inaccurate' }]);
  });

  test('an act only a person can do goes to a person at once, never sent back to triage', async () => {
    const state = replying(setting, setting);
    const driven = await drive(flow(state), state, finding);
    expect(triages(state)).toBe(1);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.notified.map((entry) => entry.key)).toEqual(['declined']);
    expect(moves(state).at(-1)).toBe('waiting:requester');
  });

  test('a risk to accept or record, given twice, is worked with the finding fixed, never handed to a person', async () => {
    const state = replying(risk, risk);
    const driven = await drive(flow(state), state, finding);
    expect(triages(state)).toBe(2);
    expect(state.prompts[1]).toContain(
      'upgrade to the fixed release and move every consumer to it',
    );
    expect(state.prompts[1]).toContain('A recorded hold or risk acceptance never ends the work');
    expect(driven.reached).toContain('plan');
    expect(state.notified.some((entry) => entry.key === 'declined')).toBe(false);
  });

  test.each(['money', 'production', 'irreversible'] as const)(
    'a "person" that needs %s goes to a person at once, even with a close that did not hold',
    async (needs) => {
      const state = replying({ ...bareClose, ask: 'Approve it.', needs });
      const driven = await drive(flow(state), state, finding);
      expect(triages(state)).toBe(1);
      expect(driven.cancelled?.code).toBe('error_flow_declined');
    },
  );

  test('a risk to accept on a finding with no fix and a scanner that cannot close is worked, so the planner mitigates in code', async () => {
    const state = replying(risk, risk);
    state.closable = false;
    const input = { ...finding, item: { ...finding.item, fixable: false } };
    const driven = await drive(flow(state), state, input);
    expect(triages(state)).toBe(2);
    expect(driven.reached).toContain('plan');
  });

  test('a risk on a finding with a fix is worked even when its scanner cannot close findings', async () => {
    const state = replying(risk, risk);
    state.closable = false;
    const input = { ...finding, item: { ...finding.item, fixable: true } };
    const driven = await drive(flow(state), state, input);
    expect(triages(state)).toBe(2);
    expect(driven.reached).toContain('plan');
  });

  test('a card whose scanner cannot close findings, with no risk on a fix, is handed to a person at once as before', async () => {
    for (const reply of [prose, bareClose, setting]) {
      const state = replying(reply);
      state.closable = false;
      const driven = await drive(flow(state), state, finding);
      expect(triages(state)).toBe(1);
      expect(driven.cancelled?.code).toBe('error_flow_declined');
    }
  });

  test('goes back at most once a run: a later triage after a wait is read as a second reply', async () => {
    const other = { title: 'Other', url: 'https://example.com/octo/example/issues/40' };
    const waiting = {
      decision: 'wait',
      reason: 'Another run may fix it.',
      facts: [],
      run: other.url,
    };
    const state = replying(bareClose, waiting, bareClose);
    state.others = [other];
    const driven = await drive(flow(state), state, finding);
    expect(triages(state)).toBe(3);
    expect(driven.reached.filter((step) => step === 'triage-wait')).toHaveLength(1);
    expect(driven.reached).toContain('plan');
    expect(state.silenced).toEqual([]);
  });

  test('never cycles: a card worked after an unproven close whose planner twice declines with an unproven close ends declined', async () => {
    const state = replying(bareClose, bareClose);
    state.replies.plan = JSON.stringify({
      decline: 'No change is needed.',
      close: { note, reason: 'unused' },
    });
    const driven = await drive(flow(state), state, finding);
    expect(triages(state)).toBe(2);
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(state.silenced).toEqual([]);
  });

  test('leaves the elsewhere send-back its own once: an elsewhere decline after a send-back about the finding still goes back', async () => {
    const elsewhere = {
      decision: 'nothing',
      reason: 'The code is not in this repository.',
      facts: [],
      elsewhere: true,
    };
    const state = replying(prose, elsewhere, { decision: 'work', reason, facts: [] });
    state.movable = ['api'];
    const driven = await drive(flow(state), state, finding);
    expect(triages(state)).toBe(3);
    expect(state.prompts[1]).toContain('Edgar did not take your last answer about this finding');
    expect(state.prompts[2]).toContain(
      'a decline because the code is in another project is not allowed',
    );
    expect(driven.reached).toContain('plan');
    const first = replying(elsewhere, prose, { decision: 'work', reason, facts: [] });
    first.movable = ['api'];
    await drive(flow(first), first, finding);
    expect(triages(first)).toBe(3);
    expect(first.prompts[2]).toContain('only for an act Edgar cannot do');
  });

  test('a second "person" with no close is worked, never handed to a person', async () => {
    const state = replying(prose, prose);
    const driven = await drive(flow(state), state, finding);
    expect(triages(state)).toBe(2);
    expect(driven.reached).toContain('plan');
    expect(state.notified.some((entry) => entry.key === 'declined')).toBe(false);
  });

  test('a Vanta-like finding with a fix and no repository named, whose scanner cannot close, is worked at once, never a person', async () => {
    const state = replying({
      ...prose,
      reason: 'The scanner names no repository for this finding.',
      ask: 'Tell me which repository holds it.',
    });
    state.closable = false;
    const { places: _places, ...item } = { ...finding.item, fixable: true };
    const driven = await drive(flow(state), state, { ...finding, item });
    expect(triages(state)).toBe(1);
    expect(driven.reached).toContain('plan');
    expect(state.notified.some((entry) => entry.key === 'declined')).toBe(false);
  });

  test('a close of some findings for a reason the scanner does not take goes back once, then is worked, never to a person', async () => {
    const tolerable = { note, reason: 'tolerable', proof: [line] };
    const state = replying({ ...bareClose, close: tolerable });
    const item = { ...finding.item, fixable: false };
    const rider = {
      ...findingItem('octo/example#13'),
      places: ['web/package.json'],
      fixable: false,
    };
    const driven = await drive(flow(state), state, { ...finding, item, riders: [rider] });
    expect(triages(state)).toBe(2);
    expect(state.prompts[1]).toContain('does not take a close for that reason');
    expect(state.silenced).toEqual([]);
    expect(driven.reached).toContain('plan');
    expect(state.notified.some((entry) => entry.key === 'declined')).toBe(false);
  });

  test('sends each kind back at most once a run: elsewhere, person, elsewhere is worked, and an unreadable reply is not asked again', async () => {
    const elsewhere = { decision: 'nothing', reason, facts: [], elsewhere: true };
    const state = replying(elsewhere, prose, elsewhere);
    state.movable = ['api'];
    const driven = await drive(flow(state), state, finding);
    expect(triages(state)).toBe(3);
    expect(driven.reached).toContain('plan');
    const asks = state.prompts.filter((prompt) =>
      prompt.includes('a decline because the code is in another project is not allowed'),
    );
    expect(asks).toHaveLength(1);
    const garbled = world();
    garbled.closable = true;
    garbled.effects['triage'] = ['not json', JSON.stringify(prose), 'still not json'].map(
      (text) => (current: World) => {
        current.replies.triage = text;
      },
    );
    await drive(flow(garbled), garbled, finding);
    expect(triages(garbled)).toBe(3);
  });

  test('a whole loop ends within its limits: triage sent back once, worked, the planner declines, plans again, and the run ends with the blocker', async () => {
    const state = replying(prose, { decision: 'work', reason, facts: [] });
    state.replies.plan = JSON.stringify({ decline: 'The build image cannot be changed here.' });
    const driven = await drive(flow(state), state, finding);
    expect(triages(state)).toBe(2);
    expect(state.log.filter((entry) => entry === 'agent:plan')).toHaveLength(2);
    expect(driven.cancelled?.code).toBe('error_flow_declined');
    expect(moves(state).at(-1)).toBe('waiting:requester');
    expect(state.owed.map((write) => write.desired).join('\n')).toContain(
      'What stopped me: The build image cannot be changed here',
    );
  });

  test('never applies to an outside author\'s card, a "nothing" or a move', async () => {
    const outside = replying(bareClose);
    await drive(flow(outside), outside, { ...finding, trust: 'outside' });
    expect(triages(outside)).toBe(1);
    const nothing = replying({ decision: 'nothing', reason, facts: [] });
    await drive(flow(nothing), nothing, finding);
    expect(nothing.prompts[1] ?? '').not.toContain('only for an act Edgar cannot do');
  });

  test('a state stored before the count still parses, and a stored count keeps the run from going back again', () => {
    const seen = { input: finding, project: world().project };
    expect(Seen.safeParse(seen).success).toBe(true);
    expect(Seen.safeParse({ ...seen, retriaged: 1 }).success).toBe(true);
    expect(Seen.safeParse({ ...seen, retriaged: 2 }).success).toBe(false);
  });
});
