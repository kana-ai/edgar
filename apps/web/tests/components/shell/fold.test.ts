import { describe, expect, test } from 'bun:test';
import { collapsedOf, sidebarCookie, sidebarCookieOf } from '#web/components/shell/fold';

describe('the sidebar cookie', () => {
  test('reads folded only from its collapsed value', () => {
    expect(sidebarCookie).toBe('edgar-sidebar');
    expect(collapsedOf('collapsed')).toBe(true);
    expect(collapsedOf('expanded')).toBe(false);
    expect(collapsedOf(undefined)).toBe(false);
  });

  test('is written for every page for a year', () => {
    expect(sidebarCookieOf(true)).toBe(
      'edgar-sidebar=collapsed; Path=/; Max-Age=31536000; SameSite=Lax',
    );
    expect(sidebarCookieOf(false)).toBe(
      'edgar-sidebar=expanded; Path=/; Max-Age=31536000; SameSite=Lax',
    );
  });
});
