import { describe, expect, test } from 'bun:test';
import { email } from '../src/index';

describe('email extension', () => {
  const { options, environment, hosts } = email.definition;

  test('needs one to twenty addresses, sends only health notices by default, and takes nothing else', () => {
    expect(options.safeParse({ to: ['team@example.com'] })).toMatchObject({
      success: true,
      data: { to: ['team@example.com'], on: ['health'], personal: 'list' },
    });
    expect(options.safeParse({ to: ['team@example.com'], personal: 'self' })).toMatchObject({
      success: true,
      data: { personal: 'self' },
    });
    expect(options.safeParse({ to: ['team@example.com'], personal: 'anyone' }).success).toBe(false);
    const older = ['pulls_ready', 'review_done', 'question', 'declined'];
    expect(options.safeParse({ to: ['team@example.com'], on: older })).toMatchObject({
      success: true,
      data: { on: older },
    });
    expect(options.safeParse(undefined).success).toBe(false);
    expect(options.safeParse({ to: [] }).success).toBe(false);
    expect(options.safeParse({ to: ['not an address'] }).success).toBe(false);
    expect(
      options.safeParse({ to: Array.from({ length: 21 }, () => 'a@example.com') }).success,
    ).toBe(false);
    expect(options.safeParse({ to: ['team@example.com'], on: ['shouted'] }).success).toBe(false);
    expect(options.safeParse({ to: ['team@example.com'], on: ['health'] })).toMatchObject({
      success: true,
      data: { on: ['health'] },
    });
    const v1 = ['declined', 'unhealthy', 'paused', 'started', 'stopped', 'daily', 'budget'];
    expect(options.safeParse({ to: ['team@example.com'], on: v1 })).toMatchObject({
      success: true,
      data: { on: v1 },
    });
    expect(options.safeParse({ to: ['team@example.com'], channel: 'x' }).success).toBe(false);
  });

  test('needs a SendGrid key and a sender address, and calls api.sendgrid.com only', () => {
    const from = 'edgar@example.com';
    expect(
      environment.safeParse({ SENDGRID_API_KEY: 'SG.abc', EDGAR_EMAIL_FROM: from }).success,
    ).toBe(true);
    expect(environment.safeParse({ SENDGRID_API_KEY: 'abc', EDGAR_EMAIL_FROM: from }).success).toBe(
      false,
    );
    expect(
      environment.safeParse({ SENDGRID_API_KEY: `SG.${'a'.repeat(300)}`, EDGAR_EMAIL_FROM: from })
        .success,
    ).toBe(false);
    expect(
      environment.safeParse({ SENDGRID_API_KEY: 'SG.abc', EDGAR_EMAIL_FROM: 'edgar' }).success,
    ).toBe(false);
    expect(hosts).toEqual(['api.sendgrid.com']);
  });

  test('keeps the key as a secret that prints hidden', () => {
    const parsed = environment.safeParse({
      SENDGRID_API_KEY: 'SG.abc',
      EDGAR_EMAIL_FROM: 'edgar@example.com',
    });
    expect(JSON.stringify(parsed.data)).toBe(
      '{"SENDGRID_API_KEY":"[secret]","EDGAR_EMAIL_FROM":"edgar@example.com"}',
    );
  });

  test('mounts a notifier', () => {
    const mount = email({ to: ['team@example.com'] });
    const built = mount.notifier?.({
      environment: { SENDGRID_API_KEY: 'SG.abc', EDGAR_EMAIL_FROM: 'edgar@example.com' },
      fetch: async () => new Response(null),
    });
    expect(built).toMatchObject({ ok: true });
  });
});
