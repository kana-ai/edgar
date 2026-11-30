import { linkTo } from '@storybook/addon-links';
import { fn } from 'storybook/test';
import type { ScreenNav } from '#ui/screens/frame/index';

/** Which story each run opens to; any other run opens the running one. */
const RUN_STORIES: Readonly<Record<string, readonly [title: string, name: string]>> = {
  'R-2488': ['Screens/Run', 'Running'],
  'R-2482': ['Screens/Run', 'Merged'],
  'R-2483': ['Screens/Run', 'Failed'],
  'R-2478': ['Screens/Run', 'Stopped'],
  'R-2486': ['Screens/Run', 'Parked, outcome unknown'],
  'R-2491': ['Screens/Run', 'Queued'],
  'R-2484': ['Screens/Decide', 'Approve a pull request'],
  'R-2489': ['Screens/Decide', 'Answer a question'],
};

/** The batch 4 pages; each title's first story is named Light. */
const PAGE_STORIES: Readonly<Record<string, string>> = {
  '/releases': 'Screens/Releases',
  '/chat': 'Screens/Chat',
  '/agents': 'Screens/Agents',
  '/integrations': 'Screens/Integrations',
  '/usage': 'Screens/Usage',
  '/settings': 'Screens/Settings',
};

/** An app path to the story that shows it. */
const storyFor = (href: string): readonly [string, string] => {
  if (href === '/') return ['Screens/Home', 'Light'];
  if (href === '/runs') return ['Screens/Runs', 'Light'];
  const page = PAGE_STORIES[href];
  if (page !== undefined) return [page, 'Light'];
  const run = /^\/runs\/([^/]+)/.exec(href)?.[1];
  if (run !== undefined) return RUN_STORIES[run] ?? ['Screens/Run', 'Running'];
  return ['Screens/Home', 'Light'];
};

/** Moves between screen stories as the app would between pages. */
export const go = (href: string): void => {
  const [title, name] = storyFor(href);
  linkTo(title, name)();
};

/**
 * The navigation every screen story shares, with the account's role under its name.
 * @param overrides What differs, e.g. a folded sidebar.
 * @returns The navigation.
 */
export const storyNav = (overrides: Partial<ScreenNav> = {}): ScreenNav => ({
  onNavigate: fn<ScreenNav['onNavigate']>(go).mockName('onNavigate'),
  onSearch: fn<ScreenNav['onSearch']>().mockName('onSearch'),
  onSettings: fn<ScreenNav['onSettings']>(() => {
    go('/settings');
  }).mockName('onSettings'),
  onTheme: fn<ScreenNav['onTheme']>().mockName('onTheme'),
  theme: 'system',
  onCollapse: fn<ScreenNav['onCollapse']>().mockName('onCollapse'),
  onSignOut: fn<NonNullable<ScreenNav['onSignOut']>>().mockName('onSignOut'),
  accountDetail: 'Workspace admin',
  running: 3,
  projects: [
    { name: 'reports-api', running: 1 },
    { name: 'web-app', running: 1 },
    { name: 'workers', running: 1 },
  ],
  ...overrides,
});
