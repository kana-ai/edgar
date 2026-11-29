import type { LoadMoreProps } from '#ui/data-display/index';
import { StatePage } from '#ui/feedback/index';
import { Button } from '#ui/button/index';
import { Figure } from '#ui/screens/figures/index';
import { PageHeader, type Remote, ScreenFrame, type ScreenNav } from '#ui/screens/frame/index';
import { ProjectMenu } from '#ui/screens/home/index';
import { ReleaseList } from './release-list';
import { ReleasesSkeleton } from './releases-skeleton';
import type { ReleasesData } from './types';

export type ReleasesScreenProps = {
  nav: ScreenNav;
  waitingCount: number;
  /** The signed-in person at the foot of the sidebar. */
  accountName: string;
  releases: Remote<ReleasesData, 'unavailable'>;
  /** The project shown; left out when the person sees no project. */
  project?: string | undefined;
  /** The projects the person can see, offered by the project menu. */
  projects: readonly string[];
  onProjectChange: (project: string) => void;
  /** The next page of releases, when there is one. */
  more?: LoadMoreProps | undefined;
  onRetry: () => void;
};

const ReleasesBody = (props: ReleasesScreenProps) => {
  const { releases, project } = props;
  if (releases.state === 'loading') return <ReleasesSkeleton releases={3} />;
  if (!releases.result.ok) {
    return (
      <StatePage
        figure={<Figure name="plug" label="A plug pulled from its socket" />}
        title="Releases didn’t load"
        action={<Button onClick={props.onRetry}>Try again</Button>}
      >
        The server didn’t answer. Release notes are kept; nothing is lost.
      </StatePage>
    );
  }
  if (project === undefined) {
    return (
      <StatePage figure={<Figure name="basket" label="An empty basket" />} title="No projects yet">
        Release notes belong to a project. Add a project to edgar.toml and its releases show here.
      </StatePage>
    );
  }
  const data = releases.result.value;
  if (data.releases.length === 0) {
    return (
      <StatePage
        figure={<Figure name="drawer" label="An empty filing drawer" />}
        title={`No releases of ${project} yet`}
      >
        A release shows once a merged card’s fix runs where the project deploys. The project needs
        [releases] in its edgar.toml.
      </StatePage>
    );
  }
  return <ReleaseList releases={data.releases} more={props.more} />;
};

/** A project's releases, newest first: each commit with the cards it shipped, breaking changes first. */
export const ReleasesScreen = (props: ReleasesScreenProps) => (
  <ScreenFrame
    current="releases"
    waitingCount={props.waitingCount}
    accountName={props.accountName}
    nav={props.nav}
  >
    <PageHeader>
      <h1 className="m-0 me-2 text-body font-medium text-ink">Releases</h1>
      {props.project === undefined ? null : (
        <ProjectMenu
          project={props.project}
          projects={props.projects}
          every={false}
          onProjectChange={(project) => {
            if (project !== undefined) props.onProjectChange(project);
          }}
        />
      )}
    </PageHeader>
    <ReleasesBody {...props} />
  </ScreenFrame>
);
