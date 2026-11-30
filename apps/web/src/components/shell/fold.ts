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

/** The cookie that remembers the sidebar's Projects group shut, so the layout draws the first paint already shut. */
export const projectsCookie = 'edgar-projects';

/**
 * Reads whether the Projects group shows its projects from its cookie.
 * @param value The cookie's value, when the browser sent one.
 * @returns False only for a group shut.
 */
export function projectsOpenOf(value: string | undefined): boolean {
  return value !== 'shut';
}

/**
 * Builds the cookie that remembers the Projects group open or shut on every page for a year.
 * @param open Whether the group shows its projects.
 * @returns The cookie line for `document.cookie`.
 */
export function projectsCookieOf(open: boolean): string {
  return `${projectsCookie}=${open ? 'open' : 'shut'}; Path=/; Max-Age=31536000; SameSite=Lax`;
}
