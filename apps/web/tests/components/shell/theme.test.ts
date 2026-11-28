import { describe, expect, test } from 'bun:test';
import {
  followTheme,
  systemScript,
  themeCookie,
  themeCookieOf,
  themeOf,
} from '#web/components/shell/theme';

/**
 * A stand-in for the page's class list and the dark-scheme media query.
 * @param dark Whether the system setting starts dark.
 * @returns The class list, the media query, the classes set so far and a way to flip the setting.
 */
function page(dark: boolean) {
  const set: string[] = [];
  const listeners = new Set<() => void>();
  const scheme = {
    matches: dark,
    addEventListener: (_type: 'change', listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: 'change', listener: () => void) => {
      listeners.delete(listener);
    },
  };
  const classes = {
    toggle: (token: string, force?: boolean) => {
      set.push(`${token}:${String(force)}`);
      return force ?? false;
    },
  };
  const flip = (next: boolean) => {
    scheme.matches = next;
    listeners.forEach((listener) => {
      listener();
    });
  };
  return { classes, scheme, set, flip, listeners };
}

describe('the theme cookie', () => {
  test('reads light and dark as chosen and anything else as the system setting', () => {
    expect(themeCookie).toBe('edgar-theme');
    expect(themeOf('light')).toBe('light');
    expect(themeOf('dark')).toBe('dark');
    expect(themeOf('system')).toBe('system');
    expect(themeOf('sepia')).toBe('system');
    expect(themeOf(undefined)).toBe('system');
  });

  test('is written for every page for a year', () => {
    expect(themeCookieOf('dark')).toBe('edgar-theme=dark; Path=/; Max-Age=31536000; SameSite=Lax');
    expect(themeCookieOf('system')).toBe(
      'edgar-theme=system; Path=/; Max-Age=31536000; SameSite=Lax',
    );
  });

  test('the first-paint script follows the system setting before React runs', () => {
    expect(systemScript).toBe(
      "document.documentElement.classList.toggle('dark',matchMedia('(prefers-color-scheme: dark)').matches)",
    );
  });

  test('a chosen appearance is drawn at once and ignores the system setting', () => {
    const fake = page(true);
    const stop = followTheme('light', fake.classes, fake.scheme);
    fake.flip(true);
    stop();
    expect(fake.set).toEqual(['dark:false']);
    expect(fake.listeners.size).toBe(0);
  });

  test('the system setting is followed live until it stops', () => {
    const fake = page(false);
    const stop = followTheme('system', fake.classes, fake.scheme);
    fake.flip(true);
    stop();
    fake.flip(false);
    expect(fake.set).toEqual(['dark:false', 'dark:true']);
    expect(fake.listeners.size).toBe(0);
  });
});
