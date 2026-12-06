import { describe, expect, test } from 'bun:test';
import { announcing, restingStage } from '../../src/card/announce';

/** The workflows' source folder, which the guard reads. */
const source = new URL('../../src/', import.meta.url).pathname;

/** Each call that tells people of a pull request: the opened comment's words, the ready notice, its queueing, and the card's move to review. */
const announcers: readonly RegExp[] = [
  /(?<!function )\bopenedText\(/,
  /(?<!function )\bpullsReady\(/,
  /notify\([^;]*'pulls_ready'/,
  /moved\([^;]*'review'/,
];

describe('announcing', () => {
  test.each([
    ['a draft nobody was told of', { unannounced: true }, 'draft', false],
    ['a ready pull request nobody was told of', { unannounced: true }, 'ready', true],
    ['a ready pull request announced before', {}, 'ready', false],
    ['a draft announced before', {}, 'draft', false],
  ] as const)('announces %s: %p', (_name, state, now, expected) => {
    expect(announcing(state, now)).toBe(expected);
  });
});

describe('restingStage', () => {
  test('a card rests in review only once its pull request was announced', () => {
    expect([restingStage({ unannounced: true }), restingStage({})]).toEqual(['working', 'review']);
  });
});

describe('the guard on every path that announces', () => {
  test('only announce.ts writes the opened comment, queues the ready notice or moves a card to review', async () => {
    const skipped: string[] = [];
    for await (const path of new Bun.Glob('**/*.ts').scan(source)) {
      if (path === 'card/announce.ts') continue;
      const text = await Bun.file(`${source}${path}`).text();
      skipped.push(
        ...announcers.filter((call) => call.test(text)).map((call) => `${path}: ${call.source}`),
      );
    }
    expect(skipped).toEqual([]);
  });
});
