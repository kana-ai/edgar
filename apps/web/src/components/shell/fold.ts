/** The cookie that remembers the sidebar folded, so the layout draws the first paint already folded. */
export const sidebarCookie = 'edgar-sidebar';

/**
 * Reads whether the sidebar is folded from its cookie.
 * @param value The cookie's value, when the browser sent one.
 * @returns True only for a folded sidebar.
 */
export function collapsedOf(value: string | undefined): boolean {
  return value === 'collapsed';
}

/**
 * Builds the cookie that remembers the sidebar's fold on every page for a year.
 * @param collapsed Whether it is folded.
 * @returns The cookie line for `document.cookie`.
 */
export function sidebarCookieOf(collapsed: boolean): string {
  return `${sidebarCookie}=${collapsed ? 'collapsed' : 'expanded'}; Path=/; Max-Age=31536000; SameSite=Lax`;
}
