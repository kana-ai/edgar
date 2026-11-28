import { useState } from 'react';
import { Button } from '#ui/button/index';
import { LoadMore, type LoadMoreProps } from '#ui/data-display/index';
import { Icon, Search01Icon, UserAdd01Icon } from '#ui/icon/index';
import { countRole, matchMembers, people } from '#ui/screens/settings/settings-logic';
import {
  type Editing,
  Mono,
  PageTitle,
  Row,
  Section,
  Value,
} from '#ui/screens/settings/sections/settings-rows';
import type { Invite, Member } from '#ui/screens/settings/types';
import type { MembersHandlers } from './member-cells';
import { type Entry, MembersTable } from './members-table';

export type MembersSectionProps = MembersHandlers & {
  members: readonly Member[];
  invites: readonly Invite[];
  editing: Editing;
  /** Below about 700px the Added by column hides first. */
  narrow: boolean;
  /** Opens your own role list, as when you try to step down. */
  openOwnRole?: boolean | undefined;
  /** The next page of members, when there is one. */
  more?: LoadMoreProps | undefined;
};

/** Everyone in the workspace with their role, the open invites last, and what each role can do. */
export const MembersSection = (props: MembersSectionProps) => {
  const { members, invites, editing, narrow } = props;
  const [query, setQuery] = useState('');
  const admins = countRole(members, 'admin');
  const entries: readonly Entry[] = [
    ...matchMembers(members, query).map((member): Entry => ({ kind: 'member', member })),
    ...invites
      .filter((invite) => invite.email.includes(query.trim().toLowerCase()))
      .map((invite): Entry => ({ kind: 'invite', invite })),
  ];
  return (
    <>
      <PageTitle title="Members and roles" editing={editing}>
        Roles come from the <Mono>[access]</Mono> grants in <Mono>edgar.toml</Mono>. A change is
        saved there, and edgard uses it after a restart.
      </PageTitle>
      <div className="mt-5 mb-2 flex items-center gap-2">
        <label className="flex h-7.5 w-55 items-center gap-1.5 rounded-control bg-panel ps-2 pe-1.5 shadow-card focus-within:ring-2 focus-within:ring-focus">
          <Icon icon={Search01Icon} size={14} className="text-faint" />
          <input
            aria-label="Search members"
            placeholder="Search members"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-body text-ink outline-none placeholder:text-faint"
          />
        </label>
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
        entries={entries}
        admins={admins}
        readOnly={editing.readOnly}
        narrow={narrow}
        openOwnRole={props.openOwnRole}
        onRoleChange={props.onRoleChange}
        onRemove={props.onRemove}
        onCancelInvite={props.onCancelInvite}
      />
      {props.more === undefined ? null : <LoadMore {...props.more} />}
      <Section title="Roles">
        <Row label="Viewer" help="Sees every run, cost and setting">
          <Value>{people(countRole(members, 'viewer'))}</Value>
        </Row>
        <Row label="Operator" help="Also answers, approves, stops and retries">
          <Value>{people(countRole(members, 'operator'))}</Value>
        </Row>
        <Row label="Admin" help="Also changes settings, members and integrations">
          <Value>{people(countRole(members, 'admin'))}</Value>
        </Row>
      </Section>
    </>
  );
};
