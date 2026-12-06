import { describe, expect, test } from 'bun:test';
import { Announcement, type FirstWords } from '../../src/card/announce';

/** The first announcement's words a test builds, counting each build. */
function counted(): { readonly builds: number[]; readonly words: () => FirstWords } {
  const builds: number[] = [];
  const notice: FirstWords['notice'] = {
    kind: 'pulls_ready',
    draft: false,
    card: undefined,
    change: undefined,
    summary: 'Fix the button',
    source: undefined,
    behalf: undefined,
    pulls: [],
    risk: undefined,
  };
  return {
    builds,
    words: () => {
      builds.push(1);
      return { opened: 'I opened a pull request for this.', notice };
    },
  };
}

describe('Announcement.decided', () => {
  test('a draft is never announced, and its words are never built', () => {
    const first = counted();
    expect([
      Announcement.decided(true, 'draft', first.words),
      Announcement.decided(false, 'draft', first.words),
    ]).toEqual([undefined, undefined]);
    expect(first.builds).toEqual([]);
  });

  test('a ready pull request nobody was told of carries the first words, built once', () => {
    const first = counted();
    const announcement = Announcement.decided(true, 'ready', first.words);
    expect(announcement?.words?.opened).toBe('I opened a pull request for this.');
    expect(announcement?.words?.notice.draft).toBe(false);
    expect(first.builds).toEqual([1]);
  });

  test('a ready pull request announced before carries no words, so it only rests in review', () => {
    const again = counted();
    const announcement = Announcement.decided(false, 'ready', again.words);
    expect(announcement).toBeInstanceOf(Announcement);
    expect(announcement?.words).toBeUndefined();
    expect(again.builds).toEqual([]);
  });
});

describe('Announcement.resting', () => {
  test('a card rests in review only once its pull request was announced', () => {
    expect(Announcement.resting(false)).toBeUndefined();
    expect(Announcement.resting(true)?.words).toBeUndefined();
  });
});
