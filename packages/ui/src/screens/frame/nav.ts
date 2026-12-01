import type { NavGroup, NavItem, Theme } from '#ui/navigation/index';
import {
  Analytics01Icon,
  BubbleChatIcon,
  Bug01Icon,
  Home01Icon,
  PlayListIcon,
  PlugSocketIcon,
  Settings01Icon,
  UserMultiple02Icon,
} from '#ui/icon/index';

export type ScreenId =
  | 'home'
  | 'runs'
  | 'errors'
  | 'chat'
  | 'agents'
  | 'integrations'
  | 'usage'
  | 'settings';

/** Where the sidebar and links go; the app routes them, stories move between screens. */
export type ScreenNav = {
  readonly onNavigate: (href: string) => void;
  readonly onSearch: () => void;
  /** Opens Settings from the account menu. */
  readonly onSettings: () => void;
  /** Signs the person out from the account menu; left out when the app cannot. */
  readonly onSignOut?: (() => void) | undefined;
  /** Picks an appearance from the account menu. */
  readonly onTheme: (theme: Theme) => void;
  /** The appearance the account menu shows as chosen. */
  readonly theme: Theme;
  readonly onCollapse: () => void;
  /** The sidebar is folded to its icon rail; open when left out. */
  readonly collapsed?: boolean | undefined;
  /** The second line under the account's name in the account menu, such as the workspace role. */
  readonly accountDetail?: string | undefined;
  /** Runs running across the projects the person can see; 0 or left out hides the Runs count. */
  readonly running?: number | undefined;
  /** Whether the person may see costs, and so Usage, Agents, Integrations and Errors: only a workspace Admin; shown when left out. */
  readonly costs?: boolean | undefined;
  /** The extension screens the person may open, listed at the end of Build. */
  readonly screens?: readonly NavItem[] | undefined;
};

export const HREF = {
  home: '/',
  runs: '/runs',
  errors: '/errors',
  chat: '/chat',
  agents: '/agents',
  integrations: '/integrations',
  usage: '/usage',
  settings: '/settings',
} as const;

export type NavCounts = {
  /** Things waiting on you; 0 hides the Home count. */
  readonly waiting: number;
  /** Extensions that need attention; 0 hides the Integrations count. */
  readonly attention?: number | undefined;
  /** Runs running; 0 hides the Runs count. */
  readonly running?: number | undefined;
  /** Whether Usage, Agents, Integrations and Errors show: only to a person who may see costs, a workspace Admin; shown when left out. */
  readonly costs?: boolean | undefined;
  /** The extension screens the person may open, at the end of Build. */
  readonly screens?: readonly NavItem[] | undefined;
};

/**
 * The app's pages in the sidebar's three labelled groups, with their counts: Work (Home, Runs, Errors, Chat), Build (Agents, Integrations, then the extensions' screens) and Workspace (Usage, Settings); what waits on you shows on Home, what runs on Runs, what needs attention on Integrations.
 * @param counts The counts, a 0 hiding its count, whether the person may see costs, which hides Usage, Agents, Integrations and Errors when not, and the extension screens they may open.
 * @returns The groups that hold a link, in order.
 */
export const navGroups = ({
  waiting,
  attention = 0,
  running = 0,
  costs = true,
  screens = [],
}: NavCounts): readonly NavGroup[] =>
  [
    {
      label: 'Work',
      items: [
        {
          id: 'home',
          label: 'Home',
          href: HREF.home,
          icon: Home01Icon,
          count:
            waiting > 0
              ? { value: waiting, meaning: 'waiting on you', shown: `${waiting} wait on you` }
              : undefined,
        },
        {
          id: 'runs',
          label: 'Runs',
          href: HREF.runs,
          icon: PlayListIcon,
          count: running > 0 ? { value: running, meaning: 'running' } : undefined,
        },
        ...(costs ? [{ id: 'errors', label: 'Errors', href: HREF.errors, icon: Bug01Icon }] : []),
        { id: 'chat', label: 'Chat', href: HREF.chat, icon: BubbleChatIcon },
      ],
    },
    {
      label: 'Build',
      items: [
        ...(costs
          ? [
              { id: 'agents', label: 'Agents', href: HREF.agents, icon: UserMultiple02Icon },
              {
                id: 'integrations',
                label: 'Integrations',
                href: HREF.integrations,
                icon: PlugSocketIcon,
                count: attention > 0 ? { value: attention, meaning: 'need attention' } : undefined,
              },
            ]
          : []),
        ...screens,
      ],
    },
    {
      label: 'Workspace',
      items: [
        ...(costs
          ? [{ id: 'usage', label: 'Usage', href: HREF.usage, icon: Analytics01Icon }]
          : []),
        { id: 'settings', label: 'Settings', href: HREF.settings, icon: Settings01Icon },
      ],
    },
  ].filter((group) => group.items.length > 0);
