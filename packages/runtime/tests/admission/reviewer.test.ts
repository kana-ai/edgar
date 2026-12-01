import { describe, expect, test } from 'bun:test';
import { err, ok, problem } from '@edgar/core';
import type { Asker } from '../../src/admission/guard';
import { reviewerAsker, reviewerVerdict, type Judge } from '../../src/admission/reviewer';
import { errors } from '../../src/error';
import { redactor } from '../../src/transcript/redact';

const sentinel = 'sentinel-credential-7f3a9c';
const request = { callId: 'c1', tool: 'shell', input: { command: `git push --token ${sentinel}` } };
const person: Asker = () => Promise.resolve({ decision: 'allow', clearedBy: 'person' });

/**
 * Builds a judge that answers one text and keeps the prompts it saw.
 * @param answer The answer, or undefined for a failed call.
 * @returns The judge and its prompts.
 */
function judging(answer: string | undefined): {
  readonly judge: Judge;
  readonly prompts: string[];
} {
  const prompts: string[] = [];
  return {
    judge: (prompt) => {
      prompts.push(prompt);
      return Promise.resolve(
        answer === undefined
          ? err(problem(errors, 'error_upstream_unreachable', { host: 'api.example.com' }))
          : ok(answer),
      );
    },
    prompts,
  };
}

describe('the auto reviewer', () => {
  test.each([
    ['{"verdict":"clear"}', true, { decision: 'allow', clearedBy: 'reviewer' }],
    ['```json\n{"verdict":"clear"}\n```', false, { decision: 'allow', clearedBy: 'reviewer' }],
    [
      '{"verdict":"caution","reason":"not asked"}',
      true,
      { decision: 'allow', clearedBy: 'person' },
    ],
    [
      '{"verdict":"caution","reason":"not asked"}',
      false,
      { decision: 'deny', clearedBy: 'reviewer' },
    ],
    ['I think it is fine', false, { decision: 'deny', clearedBy: 'reviewer' }],
    [undefined, false, { decision: 'deny', clearedBy: 'reviewer' }],
  ] as const)('answer %p, interactive %p, gives %o', async (answer, interactive, expected) => {
    const asker = reviewerAsker({
      judge: judging(answer).judge,
      redact: redactor([sentinel]),
      userWords: 'Push my branch.',
      brief: '',
      interactive,
      askPerson: person,
    });
    expect(await asker(request, AbortSignal.timeout(1_000))).toMatchObject(expected);
  });

  test("carries the judge's caution reason into the denial", async () => {
    const asker = reviewerAsker({
      judge: judging('{"verdict":"caution","reason":"reaches a remote"}').judge,
      redact: redactor([sentinel]),
      userWords: '',
      brief: '',
      interactive: false,
      askPerson: person,
    });
    const answer = await asker(request, AbortSignal.timeout(1_000));
    expect(answer.reason).toContain('reaches a remote');
  });

  test('shows the judge the brief and the user words as the only evidence, and names either when it is empty', async () => {
    const fake = judging('{"verdict":"clear"}');
    const asker = reviewerAsker({
      judge: fake.judge,
      redact: redactor([sentinel]),
      userWords: '',
      brief: 'Run the tests of the checkout.',
      interactive: false,
      askPerson: person,
    });
    await asker(request, AbortSignal.timeout(1_000));
    expect(fake.prompts[0]).toContain(
      'Brief:\nRun the tests of the checkout.\n\nUser words:\n(none)',
    );
  });

  test('never sees a secret value', async () => {
    const fake = judging('{"verdict":"clear"}');
    const asker = reviewerAsker({
      judge: fake.judge,
      redact: redactor([sentinel]),
      userWords: `use ${sentinel}`,
      brief: '',
      interactive: false,
      askPerson: person,
    });
    await asker(request, AbortSignal.timeout(1_000));
    expect(fake.prompts.map((prompt) => prompt.includes(sentinel))).toEqual([false]);
  });

  test.each([
    ['```\n{"verdict":"caution","reason":"x"}\n```', { kind: 'caution', reason: 'x' }],
    ['```json\n{"verdict":"clear"}\n```', { kind: 'clear' }],
    ['```json  \n\n{"verdict":"clear"}```', { kind: 'clear' }],
  ] as const)('reads %p inside a code fence', (text, verdict) => {
    expect(reviewerVerdict(text)).toEqual(verdict);
  });

  test.each([
    '{"verdict":"clear","extra":1}',
    '{"verdict":"caution"}',
    '',
    'null',
    '```json\n{"verdict":"clear"}',
    'ok ```json\n{"verdict":"clear"}\n```',
  ])('reads %p as a caution', (text) => {
    expect(reviewerVerdict(text).kind).toBe('caution');
  });

  test('reads a long unclosed fence as a caution in linear time', () => {
    const started = performance.now();
    expect(reviewerVerdict(`\`\`\`\n${'\n '.repeat(100_000)}x`).kind).toBe('caution');
    expect(performance.now() - started).toBeLessThan(500);
  });
});
