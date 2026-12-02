import { describe, expect, it } from 'bun:test';
import { Notifications, NotifyChoice, ReviewLevelChoice } from '../../src/wire/notifications';

const both = { chat: true, email: false };
const data = {
  chat: { linked: true, handle: 'sam.ortiz' },
  chatService: 'Slack',
  email: 'sam@example.com',
  when: { waiting: both, finished: both, failed: both, keyRefused: both, dailySummary: both },
  reviewLevel: null,
};

describe('Notifications', () => {
  it('takes a linked or unlinked chat account, a named or absent chat service, and every event, and no chat user id', () => {
    const { dailySummary: _dropped, ...fourEvents } = data.when;
    const results = [
      data,
      { ...data, chat: { linked: false }, chatService: null },
      { ...data, chat: { linked: true } },
      { ...data, chat: { linked: true, handle: 'sam', user: 'U0123' } },
      { ...data, when: fourEvents },
      { ...data, chatService: '' },
      { ...data, reviewLevel: 'ask_blockers' },
      { ...data, reviewLevel: 'yolo' },
    ].map((shown) => Notifications.safeParse(shown).success);
    expect(results).toEqual([true, true, false, false, false, false, true, false]);
  });
});

describe('NotifyChoice', () => {
  it('takes a known event and channel and a boolean', () => {
    const results = [
      { event: 'keyRefused', channel: 'email', on: true },
      { event: 'keyRefused', channel: 'sms', on: true },
      { event: 'weekly', channel: 'email', on: true },
      { event: 'failed', channel: 'chat', on: 'yes' },
    ].map((choice) => NotifyChoice.safeParse(choice).success);
    expect(results).toEqual([true, false, false, false]);
  });
});

describe('ReviewLevelChoice', () => {
  it('takes one of the four levels, and refuses any other value or none', () => {
    const results = [
      { level: 'just_fix_it' },
      { level: 'ask_blockers' },
      { level: 'ask_everything' },
      { level: 'review_only' },
      { level: 'yolo' },
      { level: null },
      {},
    ].map((choice) => ReviewLevelChoice.safeParse(choice).success);
    expect(results).toEqual([true, true, true, true, false, false, false]);
  });
});
