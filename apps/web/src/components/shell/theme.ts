import type { Theme } from '@edgar/ui/navigation';

/** The cookie that remembers the chosen appearance, so the layout draws the first paint in it. */
export const themeCookie = 'edgar-theme';

/**
 * Reads the chosen appearance from its cookie.
 * @param value The cookie's value, when the browser sent one.
 * @returns Light or dark when chosen, otherwise the system setting.
 */
export function themeOf(value: string | undefined): Theme {
  return value === 'light' || value === 'dark' ? value : 'system';
}

/**
 * Builds the cookie that remembers the appearance on every page for a year.
 * @param theme The chosen appearance.
 * @returns The cookie line for `document.cookie`.
 */
export function themeCookieOf(theme: Theme): string {
  return `${themeCookie}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

/** Runs in the head before the first paint when the system setting is followed, so a dark system never flashes light. */
export const systemScript =
  "document.documentElement.classList.toggle('dark',matchMedia('(prefers-color-scheme: dark)').matches)";

/** The dark-scheme media query, as much of it as following the system setting needs. */
export type Scheme = {
  readonly matches: boolean;
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
};

/**
 * Draws the page in the appearance and, for the system setting, follows the setting as it changes.
 * @param theme The chosen appearance.
 * @param classes The page's class list, `document.documentElement.classList`.
 * @param scheme The query `(prefers-color-scheme: dark)`.
 * @returns Stops following the system setting.
 */
export function followTheme(
  theme: Theme,
  classes: Pick<DOMTokenList, 'toggle'>,
  scheme: Scheme,
): () => void {
  if (theme !== 'system') {
    classes.toggle('dark', theme === 'dark');
    return () => undefined;
  }
  const apply = () => {
    classes.toggle('dark', scheme.matches);
  };
  apply();
  scheme.addEventListener('change', apply);
  return () => {
    scheme.removeEventListener('change', apply);
  };
}
