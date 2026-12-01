import { ArrowDown01Icon, FolderLibraryIcon, Icon } from '#ui/icon/index';
import { Tab, TabList, Tabs } from '#ui/navigation/index';
import { PageHeader } from '#ui/screens/frame/index';
import { Menu } from '#ui/surfaces/index';

export type HomeFilter = 'everyone' | 'mine';

export type HomeHeaderProps = {
  filter: HomeFilter;
  onFilterChange: (filter: HomeFilter) => void;
  /** Open runs you started; left out when there are none. */
  mineCount?: number | undefined;
  /** Today's estimated spend, and the daily limit when one is set; left out for a person who may not see costs. */
  spend?: { readonly today: string; readonly limit?: string | undefined } | undefined;
  /** The project shown; every project when left out. */
  project?: string | undefined;
  /** The projects the person can see, offered by the project menu. */
  projects: readonly string[];
  onProjectChange: (project: string | undefined) => void;
};

const isFilter = (value: string): value is HomeFilter => value === 'everyone' || value === 'mine';

const PROJECT_BUTTON =
  'ms-1 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-control border-0 bg-transparent px-2 text-body whitespace-nowrap text-text outline-none hover-fine:hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus';

export type ProjectMenuProps = Pick<HomeHeaderProps, 'project' | 'projects' | 'onProjectChange'> & {
  /** Offers All projects first; true when left out. */
  every?: boolean | undefined;
};

/** The header's project menu: the project shown, and every project the person can see. */
export const ProjectMenu = ({
  project,
  projects,
  onProjectChange,
  every = true,
}: ProjectMenuProps) => (
  <Menu.Root>
    <Menu.Trigger className={PROJECT_BUTTON}>
      <Icon icon={FolderLibraryIcon} size={14} className="text-muted" />
      {project ?? 'All projects'}
      <Icon icon={ArrowDown01Icon} size={14} className="size-3 text-faint" />
    </Menu.Trigger>
    <Menu.Popup align="start" className="w-56">
      <Menu.RadioGroup value={project ?? ''}>
        {(every ? ['', ...projects] : projects).map((choice) => (
          <Menu.RadioItem
            key={choice}
            value={choice}
            title={choice === '' ? 'All projects' : choice}
            closeOnClick
            onClick={() => {
              onProjectChange(choice === '' ? undefined : choice);
            }}
          />
        ))}
      </Menu.RadioGroup>
    </Menu.Popup>
  </Menu.Root>
);

export const HomeHeader = ({
  filter,
  onFilterChange,
  mineCount,
  spend,
  project,
  projects,
  onProjectChange,
}: HomeHeaderProps) => (
  <PageHeader
    end={
      spend === undefined ? undefined : (
        <span className="text-meta whitespace-nowrap text-muted">
          Today, est. <b className="font-medium text-ink">{spend.today}</b>
          {spend.limit === undefined ? null : ` of ${spend.limit}`}
        </span>
      )
    }
  >
    <h1 className="m-0 me-2 text-body font-medium text-ink">Home</h1>
    <Tabs
      value={filter}
      onValueChange={(next) => {
        if (isFilter(next)) onFilterChange(next);
      }}
    >
      <TabList label="Whose runs">
        <Tab value="everyone">Everyone</Tab>
        <Tab value="mine" count={mineCount}>
          Started by me
        </Tab>
      </TabList>
    </Tabs>
    <ProjectMenu project={project} projects={projects} onProjectChange={onProjectChange} />
  </PageHeader>
);
