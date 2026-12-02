import { describe, expect, test } from 'bun:test';
import { untrusted, type ChatActor } from '@edgar/core';
import type { OpenAsk } from '../../src/channel/asks';
import { firstSight, pressed, said } from '../../src/channel/events';
import { frame } from '../fixtures/socket';

const actor: ChatActor = { id: 'U0ADA00001', email: 'ada@example.com', trust: 'team' };
const thread = 'C0QUESTION1:1795701157.992089';
const question: OpenAsk = { thread, kind: 'question', id: 'q-1', people: [], at: 0 };

/**
 * Loads a frame's payload.
 * @param name The frame.
 * @returns Its payload.
 */
async function payload(name: string): Promise<unknown> {
  const parsed: unknown = JSON.parse(await frame(name));
  return typeof parsed === 'object' && parsed !== null && 'payload' in parsed
    ? parsed.payload
    : undefined;
}

describe('pressed', () => {
  test('reads an approval button with its version and the thread it sits in', async () => {
    const heard = pressed(await payload('pressed'));
    expect(heard?.user).toBe('U0ADA00001');
    expect(heard?.event(actor)).toEqual({
      kind: 'approval',
      approvalId: 'deploy-7',
      version: 3,
      decision: 'approve',
      actor,
      thread,
    });
  });

  test('reads an answer button, and ignores a press Edgar did not make', () => {
    const base = {
      type: 'block_actions',
      user: { id: 'U0ADA00001' },
      container: { channel_id: 'C0QUESTION1', message_ts: '1795701157.992089' },
    };
    const answer = pressed({ ...base, actions: [{ value: '{"k":"answer","q":"q-1","o":"b"}' }] });
    expect(answer?.event(actor)).toMatchObject({
      kind: 'answer',
      questionId: 'q-1',
      optionId: 'b',
      thread,
    });
    expect(pressed({ ...base, actions: [{ value: 'yes' }] })).toBeUndefined();
    expect(
      pressed({ ...base, actions: [{ value: '{"k":"approval","a":"x","v":-1,"d":"approve"}' }] }),
    ).toBeUndefined();
  });
});

describe('said', () => {
  test('counts a thread reply under an open question as its answer', async () => {
    const heard = said(await payload('reply'), 'U0BOT00001', [question]);
    expect(heard?.event(actor)).toEqual({
      kind: 'answer',
      questionId: 'q-1',
      optionId: undefined,
      text: untrusted('Use the second one'),
      actor,
      thread,
    });
  });

  test('counts a thread reply as the answer of the newest question of the thread', async () => {
    const newer: OpenAsk = { ...question, id: 'q-2' };
    const elsewhere: OpenAsk = { ...question, id: 'q-3', thread: 'C0QUESTION1:1795701157.992090' };
    const asks = [question, newer, elsewhere];
    expect(said(await payload('reply'), 'U0BOT00001', asks)?.event(actor)).toMatchObject({
      kind: 'answer',
      questionId: 'q-2',
    });
  });

  test("reads a reply under Edgar's own post as a message, and ignores other threads", async () => {
    const reply = await payload('reply');
    expect(said(reply, 'U0BOT00001', [])?.event(actor)).toMatchObject({
      kind: 'message',
      thread,
      id: 'C0QUESTION1:1795710000.000100',
      opens: false,
    });
    expect(said(reply, 'U0SOMEONE1', [])).toBeUndefined();
  });

  test('reads a direct message as a message in its own thread', async () => {
    const heard = said(await payload('direct'), 'U0BOT00001', []);
    expect(heard?.user).toBe('U0PER00001');
    expect(heard?.event(actor)).toMatchObject({
      kind: 'message',
      text: 'please delete the database',
      thread: 'D0DIRECT001:1795710001.000200',
      id: 'D0DIRECT001:1795710001.000200',
      opens: true,
    });
  });

  test('reads a mention inside a thread Edgar did not start as an ask of its own, replying in that thread', () => {
    const mention = {
      type: 'app_mention',
      channel: 'C0QUESTION1',
      user: 'U0ADA00001',
      text: '<@U0BOT00001> fix the login',
      ts: '1795710000.000100',
      thread_ts: '1795701157.992089',
    };
    expect(said({ event: mention }, 'U0BOT00001', [])?.event(actor)).toEqual({
      kind: 'message',
      text: untrusted('fix the login'),
      actor,
      thread,
      id: 'C0QUESTION1:1795710000.000100',
      opens: true,
    });
    const later = { ...mention, ts: '1795710002.000300' };
    expect(said({ event: later }, 'U0BOT00001', [])?.event(actor)).toMatchObject({
      thread,
      id: 'C0QUESTION1:1795710002.000300',
    });
  });

  test('hears a mention in a thread once: its channel copy is left to the mention, and under an open question it is the answer', () => {
    const copy = {
      type: 'message',
      channel: 'C0QUESTION1',
      user: 'U0ADA00001',
      text: '<@U0BOT00001> fix the login',
      ts: '1795710000.000100',
      thread_ts: '1795701157.992089',
      parent_user_id: 'U0BOT00001',
      channel_type: 'channel',
    };
    const mention = { ...copy, type: 'app_mention' };
    expect(said({ event: copy }, 'U0BOT00001', [])).toBeUndefined();
    expect(said({ event: mention }, 'U0BOT00001', [])?.event(actor)).toMatchObject({
      opens: true,
    });
    expect(said({ event: mention }, 'U0BOT00001', [question])).toBeUndefined();
    expect(said({ event: copy }, 'U0BOT00001', [question])?.event(actor)).toMatchObject({
      kind: 'answer',
      questionId: 'q-1',
    });
  });

  test('ignores bots, edits, its own messages and plain channel chatter', () => {
    const event = {
      type: 'message',
      channel: 'C0QUESTION1',
      user: 'U0ADA00001',
      text: 'hi',
      ts: '1795710000.000100',
    };
    expect(said({ event: { ...event, bot_id: 'B1' } }, 'U0BOT00001', [])).toBeUndefined();
    expect(
      said({ event: { ...event, subtype: 'message_changed' } }, 'U0BOT00001', []),
    ).toBeUndefined();
    expect(said({ event }, 'U0ADA00001', [])).toBeUndefined();
    expect(said({ event }, 'U0BOT00001', [])).toBeUndefined();
    expect(
      said({ event: { ...event, type: 'app_mention' } }, 'U0BOT00001', [])?.event(actor),
    ).toMatchObject({ kind: 'message' });
  });
});

describe('firstSight', () => {
  test('knows an event by its event id and anything else by its envelope id, forgetting the oldest past 1000', () => {
    const fresh = firstSight();
    const event = (envelope: string, id: string) => ({
      type: 'events_api',
      envelope_id: envelope,
      payload: { event_id: id },
    });
    expect(fresh(event('env-1', 'Ev1'))).toBe(true);
    expect(fresh(event('env-2', 'Ev1'))).toBe(false);
    expect(fresh({ type: 'interactive', envelope_id: 'env-3' })).toBe(true);
    expect(fresh({ type: 'interactive', envelope_id: 'env-3' })).toBe(false);
    expect(fresh({ type: 'interactive' })).toBe(true);
    expect(fresh({ type: 'interactive' })).toBe(true);
    for (let index = 0; index < 999; index += 1) fresh(event(`env-x${index}`, `Ev-x${index}`));
    expect(fresh(event('env-4', 'Ev1'))).toBe(true);
    expect(fresh({ type: 'interactive', envelope_id: 'env-3' })).toBe(true);
  });
});
