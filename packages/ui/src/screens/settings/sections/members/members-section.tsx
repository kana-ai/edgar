import { useState } from 'react';
import { Button } from '#ui/button/index';
import { Icon, Search01Icon, UserAdd01Icon } from '#ui/icon/index';
import { Tab, TabList, Tabs, usePaged } from '#ui/navigation/index';
import { FilterChip, PickOne } from '#ui/picker/index';
import { countRole, matchMembers } from '#ui/screens/settings/settings-logic';
import { type Editing, PageTitle } from '#ui/screens/settings/sections/settings-rows';
import type { Invite, Member, Role } from '#ui/screens/settings/types';
import { type MembersHandlers, ROLE_LABEL } from './member-cells';
import { type Entry, MembersTable } from './members-table';

export type MembersSectionProps = MembersHandlers & {
  members: readonly Member[];
  invites: readonly Invite[];
  editing: Editing;
  /** The workspace's name; left out when unknown. */
  workspace?: string | undefined;
  /** Below about 700px the Last active and Added by columns hide. */
  narrow: boolean;
};

/** The tab on screen: the members, or the people invited who have not signed in yet. */
type Shown = 'members' | 'invitations';

const ROLES = (['viewer', 'operator', 'admin'] as const satisfies readonly Role[]).map((role) => ({
  value: role,
  label: ROLE_LABEL[role],
}));

type RoleFilterProps = {
  role: Role | undefined;
  onRole: (role: Role | undefined) => void;
};

/**
 * The Role pill: its panel starts from the role set, and Apply keeps only the people with the role picked.
 * @param props The role set, if any, and what a change does.
 * @returns The pill.
 */
const RoleFilter = ({ role, onRole }: RoleFilterProps) => {
  const [draft, setDraft] = useState<string>(role ?? '');
  return (
    <FilterChip
      label="Role"
      value={role === undefined ? undefined : ROLE_LABEL[role]}
      applyDisabled={draft === '' || draft === role}
      onOpenChange={(open) => {
        if (open) setDraft(role ?? '');
      }}
      onApply={() => {
        onRole(ROLES.find((choice) => choice.value === draft)?.value);
      }}
      onClear={() => {
        onRole(undefined);
      }}
    >
      <PickOne
        label="Role"
        value={draft}
        options={ROLES}
        onValueChange={setDraft}
        placeholder="Choose a role"
      />
    </FilterChip>
  );
};

/**
 * Everyone in the workspace with their role and, in their own tab, the people invited who have not signed in yet; a search and a role filter narrow both, and the pager closes the page.
 * @param props The members, the invites, whether settings can change, the layout and the handlers.
 * @returns The Members page.
 */
export const MembersSection = (props: MembersSectionProps) => {
  const { members, invites, editing, workspace, narrow } = props;
  const [tab, setTab] = useState<Shown>('members');
  const [query, setQuery] = useState('');
  const [role, setRole] = useState<Role | undefined>(undefined);
  const fits = (person: { readonly role: Role }) => role === undefined || person.role === role;
  const entries: readonly Entry[] =
    tab === 'members'
      ? matchMembers(members, query)
          .filter(fits)
          .map((member): Entry => ({ kind: 'member', member }))
      : invites
          .filter((invite) => invite.email.includes(query.trim().toLowerCase()) && fits(invite))
          .map((invite): Entry => ({ kind: 'invite', invite }));
  const [shown, pager] = usePaged(entries, tab, 'ps-0 pe-0', `Pages of ${tab}`);
  const search = tab === 'members' ? 'Search members' : 'Search invitations';
  return (
    <>
      <PageTitle title="Members and roles" editing={editing}>
        Who can use EDGAR{workspace === undefined ? '' : ` in ${workspace}`}, and what each one can
        do. Members&apos; runs, keys and preferences stay theirs.
      </PageTitle>
      <Tabs
        value={tab}
        onValueChange={(next) => {
          setTab(next === 'invitations' ? 'invitations' : 'members');
        }}
        className="mt-5"
      >
        <TabList label="Members and invitations">
          <Tab value="members" count={members.length}>
            Members
          </Tab>
          <Tab value="invitations" count={invites.length}>
            Invitations
          </Tab>
        </TabList>
      </Tabs>
      <div className="mt-3 mb-2 flex flex-wrap items-center gap-2">
        <label className="flex h-7.5 w-55 max-w-full min-w-0 items-center gap-1.5 rounded-control bg-panel ps-2 pe-1.5 inset-ring-[0.5px] inset-ring-faint focus-within:inset-ring-1 focus-within:inset-ring-focus focus-within:ring-3 focus-within:ring-focus/18">
          <Icon icon={Search01Icon} size={14} className="text-faint" />
          <input
            aria-label={search}
            placeholder={search}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-body text-ink outline-none placeholder:text-muted"
          />
        </label>
        <RoleFilter role={role} onRole={setRole} />
        <span className="flex-1" />
        {editing.readOnly ? null : (
          <Button
            variant="primary"
            startIcon={<Icon icon={UserAdd01Icon} size={14} />}
            onClick={props.onInvite}
          >
            Invite
          </Button>
        )}
      </div>
      <MembersTable
        entries={shown}
        admins={countRole(members, 'admin')}
        readOnly={editing.readOnly}
        narrow={narrow}
        onRoleChange={props.onRoleChange}
        onRemove={props.onRemove}
        onCancelInvite={props.onCancelInvite}
      />
      {pager}
    </>
  );
};
