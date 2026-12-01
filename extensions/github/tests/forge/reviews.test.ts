import {
  marker,
  Secret,
  type NoteReply,
  type ReviewDismissal,
  type ReviewNote,
  type ReviewRequest,
} from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { dismissReview, replyNote, review } from '../../src/forge/reviews';
import { answer, captured, fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const Entries = z.array(z.record(z.string(), z.unknown()));

const Sent = z.object({
  event: z.string(),
  body: z.string(),
  commit_id: z.string(),
  comments: z.array(z.record(z.string(), z.unknown())),
});

/**
 * Builds a forge context over a fake fetcher.
 * @param answers The fetcher's answers, in order.
 * @returns The context and what the fetcher received.
 */
function contextWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  return {
    context: { environment: { GITHUB_TOKEN: new Secret('ghp_forge_token') }, fetch: fake.fetch },
    sent: fake.sent,
  };
}

/**
 * Loads a captured list and changes it.
 * @param name The fixture's path without `.json`.
 * @param change Changes each entry.
 * @returns The changed list as a 200 answer.
 */
async function changed(
  name: string,
  change: (entry: Record<string, unknown>, index: number) => Record<string, unknown>,
): Promise<Response> {
  const found = await captured(name);
  return answer(200, Entries.parse(found.body).map(change));
}

/**
 * Builds a review request on the captured pull request.
 * @param notes The notes.
 * @param verdict The verdict.
 * @returns The request.
 */
function requestOf(
  notes: readonly ReviewNote[],
  verdict: ReviewRequest['verdict'] = 'comment',
): ReviewRequest {
  return {
    repository: 'acme/app',
    pull: 7,
    commit: '6dcb09b5b57875f334f61aebed695e2e4193db5e',
    verdict,
    body: 'Two notes on the change.',
    notes,
    operationId: 'run-1:review',
  };
}

const first: ReviewNote = {
  path: 'src/app.ts',
  start: 42,
  end: 42,
  body: 'Name the parameter for what it holds.',
};

const second: ReviewNote = {
  path: 'src/app.ts',
  start: 57,
  end: 57,
  body: 'This branch never runs.',
};

const lines: readonly ReviewNote[] = [first, second];

const range: ReviewNote = { path: 'src/app.ts', start: 50, end: 57, body: 'Split this.' };

const verdicts: readonly (readonly [ReviewRequest['verdict'], string])[] = [
  ['comment', 'COMMENT'],
  ['changes', 'REQUEST_CHANGES'],
];

/**
 * Posts a review over the captured answers: no prior review, the posted one, then its comments.
 * @param request The review.
 * @param comments The comments' answer; the captured one by default.
 * @returns The result and the parsed body of the POST.
 */
async function posted(request: ReviewRequest, comments?: Response) {
  const { context, sent } = contextWith([
    await fixture('forge/reviews/listed'),
    await fixture('forge/reviews/posted'),
    comments ?? (await fixture('forge/reviews/comments')),
  ]);
  const result = await review(context, request, signal);
  return { result, sent, body: Sent.parse(sent[1]?.body) };
}

describe('review', () => {
  test.each(verdicts)(
    'posts a %s verdict as %s, its text ending with the marker',
    async (verdict, event) => {
      const { body, sent } = await posted(requestOf(lines, verdict));
      expect(sent.map((call) => call.init.method)).toEqual(['GET', 'POST', 'GET']);
      expect(new URL(sent[1]?.url ?? '').pathname).toBe('/repos/acme/app/pulls/7/reviews');
      expect(body.event).toBe(event);
      expect(body.commit_id).toBe('6dcb09b5b57875f334f61aebed695e2e4193db5e');
      expect(body.body).toBe(`Two notes on the change.\n\n${marker('run-1:review')}`);
    },
  );

  test('places a one-line note at its line, and a range from its first line', async () => {
    const { body } = await posted(requestOf([first, range]));
    expect(body.comments).toEqual([
      { path: 'src/app.ts', line: 42, side: 'RIGHT', body: first.body },
      {
        path: 'src/app.ts',
        line: 57,
        side: 'RIGHT',
        start_line: 50,
        start_side: 'RIGHT',
        body: 'Split this.',
      },
    ]);
  });

  test.each([
    ['plain code', 'return name;', '```suggestion\nreturn name;\n```'],
    ['code holding a fence', 'const fence = "```";', '````suggestion\nconst fence = "```";\n````'],
    ['nothing, which deletes the lines', '', '```suggestion\n```'],
  ])('fences a suggestion of %s', async (_case, suggestion, block) => {
    const { body } = await posted(requestOf([{ ...first, body: 'Do this.', suggestion }]));
    expect(body.comments[0]?.['body']).toBe(`Do this.\n\n${block}`);
  });

  test("returns each note's id, matched by path and range, and only the review's own", async () => {
    const comments = await changed('forge/reviews/comments', (entry, index) =>
      index === 1
        ? { ...entry, start_line: 50, original_start_line: 50, start_side: 'RIGHT' }
        : entry,
    );
    const { result } = await posted(requestOf([first, range]), comments);
    expect(result).toEqual({
      ok: true,
      value: {
        id: '80000001',
        url: 'https://github.com/acme/app/pull/7#pullrequestreview-80000001',
        notes: [
          { path: 'src/app.ts', start: 42, end: 42, id: '90000001' },
          { path: 'src/app.ts', start: 50, end: 57, id: '90000002' },
        ],
      },
    });
    const other = await changed('forge/reviews/comments', (entry) => ({
      ...entry,
      pull_request_review_id: 80000002,
    }));
    const unplaced = await posted(requestOf(lines), other);
    expect(unplaced.result).toMatchObject({ ok: true, value: { notes: [] } });
  });

  test('reads back a review that already carries the marker, with no second post', async () => {
    const stamp = marker('run-1:review');
    const { context, sent } = contextWith([
      await changed('forge/reviews/listed', (entry) => ({ ...entry, body: `Text\n\n${stamp}` })),
      await fixture('forge/reviews/comments'),
    ]);
    expect(await review(context, requestOf(lines), signal)).toMatchObject({
      ok: true,
      value: { id: '80000001', notes: [{ id: '90000001' }, { id: '90000002' }] },
    });
    expect(sent.map((call) => call.init.method)).toEqual(['GET', 'GET']);
  });

  test('pairs a note GitHub marks outdated by its original lines, since it nulls the new ones', async () => {
    const comments = await changed('forge/reviews/comments', (entry) => ({
      ...entry,
      line: null,
      start_line: null,
    }));
    const { result } = await posted(requestOf(lines), comments);
    expect(result).toMatchObject({
      ok: true,
      value: {
        notes: [
          { path: 'src/app.ts', start: 42, end: 42, id: '90000001' },
          { path: 'src/app.ts', start: 57, end: 57, id: '90000002' },
        ],
      },
    });
  });

  test('posts a review GitHub refused for a note outside the diff again, its notes in its text, under the same marker', async () => {
    const suggested = { ...first, body: 'Do this.', suggestion: 'return name;' };
    const { context, sent } = contextWith([
      await fixture('forge/reviews/listed'),
      await fixture('forge/reviews/outside'),
      await fixture('forge/reviews/posted'),
    ]);
    const result = await review(context, requestOf([suggested, second]), signal);
    expect(result).toMatchObject({ ok: true, value: { id: '80000001', notes: [] } });
    expect(sent.map((call) => call.init.method)).toEqual(['GET', 'POST', 'POST']);
    const again = Sent.parse(sent[2]?.body);
    expect(again.comments).toEqual([]);
    expect(again.body).toBe(
      [
        'Two notes on the change.',
        'Do this.\n\n```suggestion\nreturn name;\n```',
        'This branch never runs.',
        marker('run-1:review'),
      ].join('\n\n'),
    );
  });

  test("cuts the text of a review posted again with its notes in it to GitHub's limit, keeping whole notes, and says the rest is on the run page", async () => {
    const notes = Array.from({ length: 70 }, (_, index) => ({
      ...first,
      body: `Finding F${index + 1}.`,
      suggestion: 'x'.repeat(20_000),
    }));
    const { context, sent } = contextWith([
      await fixture('forge/reviews/listed'),
      await fixture('forge/reviews/outside'),
      await fixture('forge/reviews/posted'),
    ]);
    const result = await review(context, requestOf(notes), signal);
    expect(result.ok).toBe(true);
    const text = Sent.parse(sent[2]?.body).body;
    const ending = `F3.\n\n${'`'.repeat(3)}suggestion\n${'x'.repeat(20_000)}\n${'`'.repeat(3)}`;
    const cut = `${ending}\n\nThe rest of this review is on the run page.\n\n${marker('run-1:review')}`;
    expect([text.length <= 65_536, text.endsWith(cut), text.includes('Finding F4.')]).toEqual([
      true,
      true,
      false,
    ]);
  });

  test('maps a 422 other than a note outside the diff to invalid, with no second post', async () => {
    const other = contextWith([
      await fixture('forge/reviews/listed'),
      answer(422, { message: 'Unprocessable Entity', errors: ['Commit could not be found'] }),
    ]);
    expect(await review(other.context, requestOf(lines), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_invalid', retry: 'permanent' },
    });
    expect(other.sent).toHaveLength(2);
  });

  test('refuses a malformed answer as a bad answer', async () => {
    const found = await captured('forge/reviews/posted');
    const body = z.record(z.string(), z.unknown()).parse(found.body);
    const { context } = contextWith([
      await fixture('forge/reviews/listed'),
      answer(200, { ...body, id: 'not-a-number' }),
    ]);
    expect(await review(context, requestOf(lines), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_bad_answer' },
    });
  });

  test('refuses a commit that is not a full id without a request', async () => {
    const { context, sent } = contextWith([]);
    const request = { ...requestOf(lines), commit: 'main' };
    expect(await review(context, request, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toEqual([]);
  });
});

describe('replyNote', () => {
  const reply: NoteReply = {
    repository: 'acme/app',
    pull: 7,
    note: '90000001',
    body: 'Fixed in the next commit.',
    operationId: 'run-1:reply',
  };

  test("posts into the note's thread with the marker", async () => {
    const { context, sent } = contextWith([
      await fixture('forge/reviews/comments'),
      await fixture('forge/reviews/reply'),
    ]);
    expect(await replyNote(context, reply, signal)).toEqual({
      ok: true,
      value: { id: '90000003', url: 'https://github.com/acme/app/pull/7#discussion_r90000003' },
    });
    expect(new URL(sent[1]?.url ?? '').pathname).toBe(
      '/repos/acme/app/pulls/7/comments/90000001/replies',
    );
    expect(sent[1]?.body).toEqual({
      body: `Fixed in the next commit.\n\n${marker('run-1:reply')}`,
    });
  });

  test('fences a suggestion in the reply after its text', async () => {
    const { context, sent } = contextWith([
      await fixture('forge/reviews/comments'),
      await fixture('forge/reviews/reply'),
    ]);
    const revised = { ...reply, body: 'A new suggestion.', suggestion: 'return name;' };
    expect((await replyNote(context, revised, signal)).ok).toBe(true);
    expect(sent[1]?.body).toEqual({
      body: `A new suggestion.\n\n\`\`\`suggestion\nreturn name;\n\`\`\`\n\n${marker('run-1:reply')}`,
    });
  });

  test('reads back a reply to the note that carries the marker, with no second post', async () => {
    const found = await captured('forge/reviews/reply');
    const prior = z.record(z.string(), z.unknown()).parse(found.body);
    const stamp = marker('run-1:reply');
    const elsewhere = { ...prior, id: 90000004, in_reply_to_id: 90000002, body: stamp };
    const listed = await captured('forge/reviews/comments');
    const { context, sent } = contextWith([
      answer(200, [
        ...Entries.parse(listed.body),
        elsewhere,
        { ...prior, body: `Done\n\n${stamp}` },
      ]),
    ]);
    expect(await replyNote(context, reply, signal)).toMatchObject({
      ok: true,
      value: { id: '90000003' },
    });
    expect(sent.map((call) => call.init.method)).toEqual(['GET']);
  });

  test('refuses a note id that is not a number without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await replyNote(context, { ...reply, note: '../1' }, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toEqual([]);
  });
});

describe('dismissReview', () => {
  const dismissal: ReviewDismissal = {
    repository: 'acme/app',
    pull: 7,
    review: '80000001',
    message: 'The blockers are applied in 1234567.',
  };

  /**
   * Loads the captured review that asks for changes, in another state.
   * @param state The review's state.
   * @returns The answer.
   */
  async function reviewIn(state: string): Promise<Response> {
    const found = await captured('forge/reviews/requested');
    return answer(200, { ...z.record(z.string(), z.unknown()).parse(found.body), state });
  }

  test('withdraws its own review that asks for changes, with the message', async () => {
    const { context, sent } = contextWith([
      await fixture('forge/reviews/requested'),
      await reviewIn('DISMISSED'),
    ]);
    expect(await dismissReview(context, dismissal, signal)).toEqual({ ok: true, value: undefined });
    expect(sent.map((call) => [call.init.method, new URL(call.url).pathname])).toEqual([
      ['GET', '/repos/acme/app/pulls/7/reviews/80000001'],
      ['PUT', '/repos/acme/app/pulls/7/reviews/80000001/dismissals'],
    ]);
    expect(sent[1]?.body).toEqual({
      message: 'The blockers are applied in 1234567.',
      event: 'DISMISS',
    });
  });

  test('writes nothing for a review that no longer asks for changes', async () => {
    const { context, sent } = contextWith([await reviewIn('DISMISSED')]);
    expect(await dismissReview(context, dismissal, signal)).toEqual({ ok: true, value: undefined });
    expect(sent.map((call) => call.init.method)).toEqual(['GET']);
  });

  test("passes GitHub's refusal through as denied", async () => {
    const { context } = contextWith([
      await fixture('forge/reviews/requested'),
      answer(403, { message: 'Resource not accessible by integration' }),
    ]);
    expect(await dismissReview(context, dismissal, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_denied', kind: 'denied', retry: 'permanent' },
    });
  });

  test('refuses a review id that is not a number without a request', async () => {
    const { context, sent } = contextWith([]);
    expect(await dismissReview(context, { ...dismissal, review: '../1' }, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toEqual([]);
  });
});
