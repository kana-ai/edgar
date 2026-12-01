import { describe, expect, test } from 'bun:test';
import {
  chosenOf,
  preferenceCookieOf,
  startOptions,
  startRedirectOf,
  zoneOptionsOf,
} from '#web/library/rules/preferences';

describe('chosenOf', () => {
  test('shows times in the zone the browser chose and keeps its start page', () => {
    expect(chosenOf('Asia/Tokyo', 'runs', 'Europe/Berlin')).toEqual({
      zone: 'Asia/Tokyo',
      zoneChoice: 'Asia/Tokyo',
      workspaceZone: 'Europe/Berlin',
      startPage: 'runs',
    });
  });

  test('follows the workspace and opens Home when nothing or nothing known was chosen', () => {
    const fallback = {
      zone: 'Europe/Berlin',
      zoneChoice: 'workspace',
      workspaceZone: 'Europe/Berlin',
      startPage: 'home',
    } as const;
    expect([
      chosenOf(undefined, undefined, 'Europe/Berlin'),
      chosenOf('workspace', 'settings', 'Europe/Berlin'),
      chosenOf('Mars/Olympus', '', 'Europe/Berlin'),
    ]).toEqual([fallback, fallback, fallback]);
  });
});

describe('zoneOptionsOf', () => {
  test('offers the workspace zone first, then UTC once and every runtime zone', () => {
    const options = zoneOptionsOf('Europe/Berlin');
    const values = options.map((option) => option.value);
    expect([
      options[0],
      values.filter((value) => value === 'UTC').length,
      values.includes('Asia/Tokyo'),
    ]).toEqual([{ value: 'workspace', label: 'Workspace default · Europe/Berlin' }, 1, true]);
  });
});

describe('startOptions', () => {
  test('lists Home, Runs and Chat in that order', () => {
    expect(startOptions.map((option) => option.label)).toEqual(['Home', 'Runs', 'Chat']);
  });
});

describe('preferenceCookieOf', () => {
  test('keeps the choice on every page for a year', () => {
    expect(preferenceCookieOf('edgar-time-zone', 'Asia/Tokyo')).toBe(
      'edgar-time-zone=Asia/Tokyo; Path=/; Max-Age=31536000; SameSite=Lax',
    );
  });
});

describe('startRedirectOf', () => {
  test('sends a browser that opens the bare address from outside to its start page', () => {
    expect([
      startRedirectOf('runs', 'none', {}),
      startRedirectOf('chat', 'cross-site', {}),
      startRedirectOf('runs', 'same-site', {}),
    ]).toEqual(['/runs', '/chat', '/runs']);
  });

  test('keeps Home when it was chosen, clicked inside the app, asked for with a query, or the browser says nothing', () => {
    expect([
      startRedirectOf('home', 'none', {}),
      startRedirectOf('runs', 'same-origin', {}),
      startRedirectOf('runs', 'none', { project: 'web' }),
      startRedirectOf('runs', null, {}),
    ]).toEqual([undefined, undefined, undefined, undefined]);
  });
});
