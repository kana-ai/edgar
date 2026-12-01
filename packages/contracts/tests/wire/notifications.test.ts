import { describe, expect, it } from 'bun:test';
import { Notifications, NotifyChoice } from '../../src/wire/notifications';

const both = { slack: true, email: false };
const data = {
  slack: { linked: true, handle: 'sam.ortiz' },
  email: 'sam@example.com',
  when: { waiting: both, finished: both, failed: both, keyRefused: both, dailySummary: both },
};

describe('Notifications', () => {
  it('takes a linked or unlinked Slack, and every event, and no Slack user id', () => {
    const { dailySummary: _dropped, ...fourEvents } = data.when;
    const results = [
      data,
      { ...data, slack: { linked: false } },
      { ...data, slack: { linked: true } },
      { ...data, slack: { linked: true, handle: 'sam', user: 'U0123' } },
      { ...data, when: fourEvents },
    ].map((shown) => Notifications.safeParse(shown).success);
    expect(results).toEqual([true, true, false, false, false]);
  });
});

describe('NotifyChoice', () => {
  it('takes a known event and channel and a boolean', () => {
    const results = [
      { event: 'keyRefused', channel: 'email', on: true },
      { event: 'keyRefused', channel: 'sms', on: true },
      { event: 'weekly', channel: 'email', on: true },
      { event: 'failed', channel: 'slack', on: 'yes' },
    ].map((choice) => NotifyChoice.safeParse(choice).success);
    expect(results).toEqual([true, false, false, false]);
  });
});
