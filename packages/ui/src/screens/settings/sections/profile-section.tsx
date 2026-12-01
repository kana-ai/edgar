import { useState } from 'react';
import { Button } from '#ui/button/index';
import { Input } from '#ui/field/index';
import { ROLE_LABEL } from '#ui/screens/settings/sections/members/member-cells';
import {
  type Editing,
  PageTitle,
  Row,
  Section,
  Value,
} from '#ui/screens/settings/sections/settings-rows';
import type { Outcome } from '#ui/screens/settings/settings-props';
import type { ProfileData, Role } from '#ui/screens/settings/types';

/** What each role may do, under the role you hold. */
const ROLE_HELP = {
  admin: 'Set by an Admin. Admins also change settings, members and integrations.',
  operator: 'Set by an Admin. Operators also answer, approve, stop and retry.',
  viewer: 'Set by an Admin. Viewers see runs; Operators also answer, approve, stop and retry.',
} as const satisfies Record<Role, string>;

/**
 * Your name as a field: it saves when you leave it or press Enter, if it changed, and shows the server's refusal under it.
 * @param props The saved name and what saves a new one.
 * @returns The field.
 */
const NameField = ({ saved, onName }: { saved: string; onName: (name: string) => Outcome }) => {
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<string | undefined>(undefined);
  const save = async () => {
    const name = draft.trim();
    if (name === saved || name === '') {
      setDraft(saved);
      return;
    }
    const outcome = await onName(name);
    setError(outcome.ok ? undefined : outcome.message);
  };
  return (
    <span className="flex w-60 flex-col gap-1">
      <Input
        aria-label="Name"
        aria-invalid={error !== undefined}
        className="h-8"
        value={draft}
        onValueChange={(next: string) => {
          setDraft(next);
        }}
        onBlur={() => {
          void save();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
      {error === undefined ? null : <span className="text-meta text-bad">{error}</span>}
    </span>
  );
};

/**
 * Who you are in the workspace: the name you choose, your email, how you signed in and your role, and leaving the workspace.
 * @param props Your profile, the editing state for the title's locked line, what saves your name and what asks to leave.
 * @returns The Profile page.
 */
export const ProfileSection = ({
  profile,
  editing,
  onName,
  onLeave,
}: {
  profile: ProfileData;
  editing: Editing;
  onName: (name: string) => Outcome;
  onLeave: () => void;
}) => (
  <>
    <PageTitle title="Profile" editing={{ ...editing, readOnly: false }}>
      How teammates see you on runs, answers and in the audit log.
    </PageTitle>
    <Section title="You">
      <Row label="Name" help="Shown on runs you start and answers you give.">
        <NameField saved={profile.name ?? ''} onName={onName} />
      </Row>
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
    <Section title="Leave the workspace">
      <Row
        label={`Leave ${profile.workspace ?? 'this workspace'}`}
        help="Runs you started keep going and stay in the history. Your model keys are removed."
      >
        <Button onClick={onLeave}>Leave</Button>
      </Row>
    </Section>
  </>
);
