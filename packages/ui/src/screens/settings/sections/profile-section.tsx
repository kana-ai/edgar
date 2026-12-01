import { ROLE_LABEL } from '#ui/screens/settings/sections/members/member-cells';
import {
  type Editing,
  PageTitle,
  Row,
  Section,
  Value,
} from '#ui/screens/settings/sections/settings-rows';
import type { ProfileData, Role } from '#ui/screens/settings/types';

/** What each role may do, under the role you hold. */
const ROLE_HELP = {
  admin: 'Set by an Admin. Admins also change settings, members and integrations.',
  operator: 'Set by an Admin. Operators also answer, approve, stop and retry.',
  viewer: 'Set by an Admin. Viewers see runs; Operators also answer, approve, stop and retry.',
} as const satisfies Record<Role, string>;

/**
 * Who you are in the workspace: your email, how you signed in and your role, each read-only.
 * shortcut: no display name and no way to leave, since the account route has neither; add both rows when it does.
 * @param props Your profile and the editing state, read only for the title's locked line.
 * @returns The Profile page.
 */
export const ProfileSection = ({
  profile,
  editing,
}: {
  profile: ProfileData;
  editing: Editing;
}) => (
  <>
    <PageTitle title="Profile" editing={{ ...editing, readOnly: false }}>
      How teammates see you on runs, answers and in the audit log.
    </PageTitle>
    <Section title="You">
      <Row
        label="Email"
        help={
          profile.signIn === undefined
            ? 'The address EDGAR knows you by.'
            : `From your sign-in. Change it with ${profile.signIn.method}, then sign in again.`
        }
      >
        <Value>{profile.email}</Value>
      </Row>
      {profile.signIn === undefined ? null : (
        <Row
          label="Signed in with"
          help="The workspace’s sign-in method. EDGAR checks it on every request."
        >
          <Value sub={profile.signIn.domain}>{profile.signIn.method}</Value>
        </Row>
      )}
      <Row label="Role" help={ROLE_HELP[profile.role]}>
        <span className="inline-flex h-5 items-center rounded-chip bg-wash px-1.5 text-meta font-medium text-text">
          {ROLE_LABEL[profile.role]}
        </span>
      </Row>
    </Section>
  </>
);
