import type { NavGroup, Theme } from '#ui/navigation/index';
import {
  Analytics01Icon,
  BubbleChatIcon,
  Home01Icon,
  PlayListIcon,
  PlugSocketIcon,
  Rocket01Icon,
  Settings01Icon,
  UserMultiple02Icon,
} from '#ui/icon/index';

export type ScreenId =
  | 'home'
  | 'runs'
  | 'releases'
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
};

export const HREF = {
  home: '/',
  runs: '/runs',
  releases: '/releases',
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
};

export const navGroups = ({ waiting, attention = 0 }: NavCounts): readonly NavGroup[] => [
  {
    label: 'Main',
    hideLabel: true,
    items: [
      {
        id: 'home',
        label: 'Home',
        href: HREF.home,
        icon: Home01Icon,
        count: waiting > 0 ? { value: waiting, meaning: 'waiting on you' } : undefined,
      },
      { id: 'runs', label: 'Runs', href: HREF.runs, icon: PlayListIcon },
      { id: 'releases', label: 'Releases', href: HREF.releases, icon: Rocket01Icon },
      { id: 'chat', label: 'Chat', href: HREF.chat, icon: BubbleChatIcon },
    ],
  },
  {
    label: 'Workspace',
    items: [
      { id: 'agents', label: 'Agents', href: HREF.agents, icon: UserMultiple02Icon },
      {
        id: 'integrations',
        label: 'Integrations',
        href: HREF.integrations,
        icon: PlugSocketIcon,
        count: attention > 0 ? { value: attention, meaning: 'need attention' } : undefined,
      },
      { id: 'usage', label: 'Usage', href: HREF.usage, icon: Analytics01Icon },
      { id: 'settings', label: 'Settings', href: HREF.settings, icon: Settings01Icon },
    ],
  },
];
