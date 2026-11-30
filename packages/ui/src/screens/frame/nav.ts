import type { DotTone, NavGroup, Theme } from '#ui/navigation/index';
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
  /** Runs running across the projects the person can see; 0 or left out hides the Runs count. */
  readonly running?: number | undefined;
  /** The projects the person can see, each opening its runs, with its running count. */
  readonly projects?: readonly SidebarProject[] | undefined;
  /** Whether the Projects group shows its projects; open when left out. */
  readonly projectsOpen?: boolean | undefined;
  /** Shows or hides the projects; left out, the Projects heading is not a button. */
  readonly onProjects?: (() => void) | undefined;
};

/** One project in the sidebar: its name and how many of its runs are running. */
export type SidebarProject = { readonly name: string; readonly running: number };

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
  /** Runs running; 0 hides the Runs count. */
  readonly running?: number | undefined;
};

/**
 * The app's pages in the sidebar's three labelled groups, with their counts: Work (Home, Runs, Chat), Build (Agents, Integrations, Releases) and Workspace (Usage, Settings); what waits on you shows on Home, what runs on Runs, what needs attention on Integrations.
 * @param counts The counts; a 0 hides its count.
 * @returns The groups, in order.
 */
export const navGroups = ({
  waiting,
  attention = 0,
  running = 0,
}: NavCounts): readonly NavGroup[] => [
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
      { id: 'chat', label: 'Chat', href: HREF.chat, icon: BubbleChatIcon },
    ],
  },
  {
    label: 'Build',
    items: [
      { id: 'agents', label: 'Agents', href: HREF.agents, icon: UserMultiple02Icon },
      {
        id: 'integrations',
        label: 'Integrations',
        href: HREF.integrations,
        icon: PlugSocketIcon,
        count: attention > 0 ? { value: attention, meaning: 'need attention' } : undefined,
      },
      { id: 'releases', label: 'Releases', href: HREF.releases, icon: Rocket01Icon },
    ],
  },
  {
    label: 'Workspace',
    items: [
      { id: 'usage', label: 'Usage', href: HREF.usage, icon: Analytics01Icon },
      { id: 'settings', label: 'Settings', href: HREF.settings, icon: Settings01Icon },
    ],
  },
];

/** The dots of the projects, in turn. */
const DOTS: readonly [DotTone, ...DotTone[]] = ['run', 'ok', 'wait'];

/**
 * The Projects group: each project opens the runs of that project, with a dot of its own and its running count.
 * @param projects The projects the person can see.
 * @param fold Whether the group shows its projects and what toggles it; left out, they always show.
 * @returns The group, or none when there is no project.
 */
export const projectGroups = (
  projects: readonly SidebarProject[],
  fold?: NavGroup['fold'],
): readonly NavGroup[] =>
  projects.length === 0
    ? []
    : [
        {
          label: 'Projects',
          fold,
          items: projects.map((project, index) => ({
            id: `project:${project.name}`,
            label: project.name,
            href: `${HREF.runs}?${new URLSearchParams({ project: project.name }).toString()}`,
            dot: DOTS[index % DOTS.length] ?? DOTS[0],
            count: project.running > 0 ? { value: project.running, meaning: 'running' } : undefined,
          })),
        },
      ];
