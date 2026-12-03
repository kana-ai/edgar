import { Jump } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import type { Reask } from '../../src/shared/state';
import { replyJson, reread } from '../../src/shared/reply';

const Shape = z.strictObject({ title: z.string().max(5), tags: z.array(z.string()).max(1) });

/** A state an agent step reads, with or without a reply sent back. */
interface Carried {
  readonly input: string;
  readonly reask?: Reask;
}

const state: Carried = { input: 'card' };

describe('reread', () => {
  test('reads a reply that matches, with the state rid of an earlier reask', () => {
    const asked: Carried = {
      input: 'card',
      reask: { step: 'plan', problems: ['x: y'], reply: '{}' },
    };
    const read = reread('plan', { text: '{"title":"ok","tags":[]}' }, Shape, asked);
    expect(read).toEqual({
      ok: true,
      value: { value: { title: 'ok', tags: [] }, state: { input: 'card' } },
    });
  });

  test('sends the first reply that does not match back to its step, naming each problem', () => {
    const text = JSON.stringify({ title: 'too long', tags: ['a', 'b'], extra: 1 });
    const read = reread('plan', { text }, Shape, state);
    const jump = read.ok && read.value instanceof Jump ? read.value : undefined;
    expect(jump?.goto).toBe('plan');
    expect(jump?.output).toEqual({
      input: 'card',
      reask: {
        step: 'plan',
        problems: [
          'title: at most 5 characters; yours had 8',
          'tags: at most 1 items; yours had 2',
          'the top level: Unrecognized key: "extra"',
        ],
        reply: text,
      },
    });
  });

  test('names a reply that is not JSON as such', () => {
    const read = reread('plan', { text: 'I made a plan.' }, Shape, state);
    const jump = read.ok && read.value instanceof Jump ? read.value : undefined;
    expect(jump?.output.reask?.problems).toEqual(['the top level: not JSON']);
  });

  test.each([
    '```json\n{"title":"ok","tags":[]}\n```',
    '  ```\n{"title":"ok","tags":[]}\n```\n',
    '```JSON\n{"title":"ok","tags":[]}```',
  ])('reads a reply wrapped whole in one code fence as its JSON: %p', (text) => {
    expect(reread('plan', { text }, Shape, state)).toEqual({
      ok: true,
      value: { value: { title: 'ok', tags: [] }, state: { input: 'card' } },
    });
  });

  test.each([
    ['prose before an object', 'I made the plan.\n{"title":"ok","tags":[]}'],
    ['an object with a stray fence after it', '{"title":"ok","tags":[]}\n```'],
    ['prose before a fenced block', 'Here it is:\n```json\n{"title":"ok","tags":[]}\n```\nDone.'],
    ['an earlier brace inside the prose', 'I kept {braces} in the text.\n{"title":"ok","tags":[]}'],
    ['an example object before the last one', 'Like {"title":"no"}, so:\n{"title":"ok","tags":[]}'],
  ])('reads %s as its JSON', (_shape, text) => {
    expect(reread('plan', { text }, Shape, state)).toEqual({
      ok: true,
      value: { value: { title: 'ok', tags: [] }, state: { input: 'card' } },
    });
  });

  test('reads the outer object when a reply holds two', () => {
    const text = 'First {"a":1} then {"b":{"c":2}}';
    expect(replyJson(text)).toEqual({ ok: true, value: { b: { c: 2 } } });
  });

  test('the schema still decides on a value found inside prose', () => {
    const text = 'Here:\n{"title":"too long","tags":[]}';
    const read = reread('plan', { text }, Shape, state);
    const jump = read.ok && read.value instanceof Jump ? read.value : undefined;
    expect(jump?.output.reask?.problems).toEqual(['title: at most 5 characters; yours had 8']);
  });

  test('gives up on prose with braces but no object', () => {
    expect(replyJson('{ not json } and { neither }')).toEqual({ ok: false, error: 'not JSON' });
  });

  test('keeps the reply only up to its limit', () => {
    const read = reread('plan', { text: 'x'.repeat(30_000) }, Shape, state);
    const jump = read.ok && read.value instanceof Jump ? read.value : undefined;
    expect(jump?.output.reask?.reply).toHaveLength(20_000);
  });

  test('stops a second reply that does not match, telling people in plain words and keeping the first problem for the fix', () => {
    const asked = { input: 'card', reask: { step: 'plan', problems: ['x: y'], reply: '{}' } };
    const read = reread('plan', { text: '{"title":"too long","tags":[]}' }, Shape, asked);
    expect(read).toMatchObject({
      ok: false,
      error: { code: 'error_flow_answer_invalid', retry: 'permanent', progress: 'not_sent' },
    });
    const { message, fix } = read.ok ? { message: '', fix: '' } : read.error;
    expect([message.includes('title'), message.includes('plan'), fix.includes('title')]).toEqual([
      false,
      false,
      true,
    ]);
  });

  test("another step's reask does not count against this step", () => {
    const asked = { input: 'card', reask: { step: 'triage', problems: ['x: y'], reply: '{}' } };
    const read = reread('plan', { text: 'no' }, Shape, asked);
    expect(read.ok && read.value instanceof Jump ? read.value.goto : undefined).toBe('plan');
  });
});
