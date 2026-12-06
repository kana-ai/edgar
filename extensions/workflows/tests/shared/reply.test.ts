import { Jump } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { ok } from '@edgar/core';
import type { Reask } from '../../src/shared/state';
import { carried, replyJson, reread } from '../../src/shared/reply';
import { errors } from '../../src/error';
import { cardToPr } from '../../src/card/workflow';
import { cardRevise } from '../../src/conversation/revise';
import { pullReview } from '../../src/pull/workflow';
import { locally, ports, threadPorts, world } from './world';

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

/**
 * Names every step of the workflows that review and change code, read from their definitions.
 * @returns The step names.
 */
function stepNames(): readonly string[] {
  const built = [
    cardToPr(ports(world())),
    cardRevise(threadPorts(world())),
    pullReview(ports(world())),
  ];
  expect(built.every((each) => each.ok)).toBe(true);
  return [
    ...new Set(built.flatMap((each) => (each.ok ? each.value.steps.map((step) => step.name) : []))),
  ];
}

/**
 * Tells whether a text names a step, as a whole word.
 * @param text The text.
 * @param step The step's name.
 * @returns True when the text names it.
 */
function names(text: string, step: string): boolean {
  const escaped = step.replaceAll(/[.*+?^${}()|[\]\\-]/g, String.raw`\$&`);
  return new RegExp(`(^|[^a-z-])${escaped}($|[^a-z-])`, 'i').test(text);
}

/**
 * What a failure says to a person: its sentence and its fix.
 * @param failure The failure.
 * @returns Both, joined.
 */
function spoken(failure: object): string {
  const message =
    'message' in failure && typeof failure.message === 'string' ? failure.message : '';
  const fix = 'fix' in failure && typeof failure.fix === 'string' ? failure.fix : '';
  return `${message} ${fix}`;
}

describe('reply texts never name a step', () => {
  const steps = stepNames();

  test('the workflows define the steps the guard reads', () => {
    expect(steps).toContain('bounce');
    expect(steps).toContain('gate-decided');
  });

  test('a stored state that no longer parses says so without the step it was stored at', async () => {
    const stored = { stored: async () => ok({}) };
    for (const step of steps) {
      const read = await locally(step, (context) =>
        carried(stored, context, step, z.strictObject({ needed: z.string() })),
      );
      expect(read.ok).toBe(false);
      if (read.ok) continue;
      expect({ step, named: names(spoken(read.error), step) }).toEqual({ step, named: false });
    }
  });

  test('a reply that still does not match after it was sent back says so without its step', () => {
    for (const step of steps) {
      const asked = { input: 'card', reask: { step, problems: ['x: y'], reply: '{}' } };
      const read = reread(step, { text: 'not json' }, Shape, asked);
      expect(read.ok).toBe(false);
      if (read.ok) continue;
      expect({ step, named: names(spoken(read.error), step) }).toEqual({ step, named: false });
    }
  });

  test('no text in the error catalog takes a step name to fill in', () => {
    const filled = Object.entries(errors).filter(([, entry]) =>
      `${entry.description} ${entry.fix}`.includes('#{step}'),
    );
    expect(filled.map(([code]) => code)).toEqual([]);
  });
});
