import { describe, expect, test } from 'bun:test';
import {
  collapsedOf,
  projectsCookie,
  projectsCookieOf,
  projectsOpenOf,
  sidebarCookie,
  sidebarCookieOf,
} from '#web/components/shell/fold';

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

describe('the Projects cookie', () => {
  test('opens the group unless it was shut', () => {
    expect(projectsCookie).toBe('edgar-projects');
    expect(projectsOpenOf(undefined)).toBe(true);
    expect(projectsOpenOf('open')).toBe(true);
    expect(projectsOpenOf('shut')).toBe(false);
  });

  test('keeps the group shut across a reload, since the next page reads what the toggle wrote', () => {
    const written = projectsCookieOf(false);
    expect(written).toBe('edgar-projects=shut; Path=/; Max-Age=31536000; SameSite=Lax');
    const value = /^edgar-projects=([a-z]+);/.exec(written)?.[1];
    expect(projectsOpenOf(value)).toBe(false);
    expect(projectsCookieOf(true)).toBe(
      'edgar-projects=open; Path=/; Max-Age=31536000; SameSite=Lax',
    );
  });
});
