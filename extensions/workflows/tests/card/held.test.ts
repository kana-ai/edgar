import { describe, expect, test } from 'bun:test';
import { owesQuestion } from '../../src/card/held';
import { cardToPr } from '../../src/card/workflow';
import { Drafted } from '../../src/shared/state';
import { drive, ports, world } from '../shared/world';

const team = {
  trust: 'team',
  item: {
    upstreamId: 'octo/example#12',
    key: 'octo/example#12',
    version: '1',
    authorId: 'member-1',
    title: 'The button submits twice',
    body: 'Clicking it once sends two requests.',
    labels: ['bug'],
    url: 'https://example.com/octo/example/issues/12',
    state: 'open',
  },
};

describe('owesQuestion', () => {
  test('a held draft owes its question for what review left open, but not while a push nobody judged holds it too', async () => {
    const state = world();
    const built = cardToPr(ports(state));
    if (!built.ok) throw new Error(built.error.code);
    await drive(built.value, state, team);
    const drafted = Drafted.parse(state.stored.get('ready'));
    const left = { what: 'TLS on every database', why: 'Upheld', path: 'src/db.ts' };
    const vetting = { ...drafted.vetting, verdict: 'hold' as const, leftOpen: [left] };
    const held = { ...drafted, vetting };
    expect(owesQuestion(held, 'draft')).toBe(true);
    expect(owesQuestion({ ...held, vetting: { ...vetting, unjudged: true } }, 'draft')).toBe(false);
  });
});
