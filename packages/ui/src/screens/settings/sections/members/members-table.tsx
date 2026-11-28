import { type Column, Table } from '#ui/data-display/index';
import type { Invite, Member } from '#ui/screens/settings/types';
import { type MembersHandlers, More, ROLE_LABEL, RoleCell } from './member-cells';

export type Entry =
  | { readonly kind: 'member'; readonly member: Member }
  | { readonly kind: 'invite'; readonly invite: Invite };

const first = (name: string): string => name.split(' ')[0] ?? name;

export type MembersTableProps = Pick<
  MembersHandlers,
  'onRoleChange' | 'onRemove' | 'onCancelInvite'
> & {
  entries: readonly Entry[];
  /** Admins in the workspace; the last one can't leave or step down. */
  admins: number;
  readOnly: boolean;
  /** Below about 700px the Added by column hides first. */
  narrow: boolean;
  openOwnRole?: boolean | undefined;
};

/** Members then open invites, each with its role and a menu. */
export const MembersTable = (props: MembersTableProps) => {
  const { admins, narrow } = props;
  const columns: Column<Entry>[] = [
    {
      id: 'name',
      header: 'Name',
      cell: (entry) =>
        entry.kind === 'member' ? (
          <span className="flex flex-col">
            <span className="truncate font-medium text-ink">
              {entry.member.name}
              {entry.member.you === true ? (
                <span className="font-normal text-muted"> (you)</span>
              ) : null}
            </span>
            <span className="truncate text-meta text-muted">{entry.member.email}</span>
          </span>
        ) : (
          <span className="flex flex-col">
            <span className="truncate font-medium text-ink">{entry.invite.email}</span>
            <span className="truncate text-meta text-muted">
              {`Invited as ${ROLE_LABEL[entry.invite.role]} · ${entry.invite.left}`}
            </span>
          </span>
        ),
    },
    {
      id: 'role',
      header: 'Role',
      width: '152px',
      cell: (entry) =>
        entry.kind === 'member' ? (
          <RoleCell
            member={entry.member}
            lastAdmin={entry.member.you === true && entry.member.role === 'admin' && admins === 1}
            readOnly={props.readOnly}
            defaultOpen={props.openOwnRole === true && entry.member.you === true}
            onRoleChange={props.onRoleChange}
          />
        ) : (
          <span className="inline-flex h-5 items-center rounded-chip bg-wash px-1.5 text-meta font-medium text-text">
            Invited
          </span>
        ),
    },
    {
      id: 'active',
      header: 'Last active',
      width: '124px',
      cell: (entry) => (
        <span className="text-meta text-muted">
          {entry.kind === 'member' ? entry.member.lastActive : '—'}
        </span>
      ),
    },
    ...(narrow
      ? []
      : [
          {
            id: 'added',
            header: 'Added by',
            width: '188px',
            cell: (entry: Entry) => (
              <span className="text-meta text-muted">
                {entry.kind === 'member' ? entry.member.addedBy : entry.invite.addedBy}
              </span>
            ),
          },
        ]),
    {
      id: 'more',
      header: <span className="sr-only">Actions</span>,
      width: '44px',
      align: 'end',
      cell: (entry) => {
        if (props.readOnly) return null;
        if (entry.kind === 'invite') {
          return (
            <More
              label="More for the invite"
              item="Cancel the invite"
              disabled={false}
              onSelect={() => {
                props.onCancelInvite(entry.invite.email);
              }}
            />
          );
        }
        const { member } = entry;
        const you = member.you === true;
        return (
          <More
            label={`More for ${member.name}`}
            item={you ? 'Leave the workspace' : `Remove ${first(member.name)}`}
            disabled={you && member.role === 'admin' && admins === 1}
            onSelect={() => {
              props.onRemove(member.id);
            }}
          />
        );
      },
    },
  ];
  return (
    <Table
      label="Members"
      columns={columns}
      rows={props.entries}
      rowKey={(entry) => (entry.kind === 'member' ? entry.member.id : entry.invite.email)}
      className="[&_tbody_tr]:h-13"
    />
  );
};
