import { Button } from '#ui/button/index';
import { Select, type SelectOption } from '#ui/field/index';
import { Icon, MoreHorizontalIcon } from '#ui/icon/index';
import type { Member, Role } from '#ui/screens/settings/types';
import { Menu } from '#ui/surfaces/index';

const ROLES = [
  { value: 'admin', label: 'Admin', description: 'Settings, members, integrations' },
  { value: 'operator', label: 'Operator', description: 'Answers, approves, stops, retries' },
  { value: 'viewer', label: 'Viewer', description: 'Sees everything' },
] as const satisfies readonly (SelectOption & { value: Role })[];

export const ROLE_LABEL = {
  admin: 'Admin',
  operator: 'Operator',
  viewer: 'Viewer',
} as const satisfies Record<Role, string>;

const isRole = (value: string): value is Role => ROLES.some((role) => role.value === value);

export type MembersHandlers = {
  onRoleChange: (memberId: string, role: Role) => void;
  onInvite: () => void;
  onRemove: (memberId: string) => void;
  onCancelInvite: (email: string) => void;
};

/** A row's one-item menu: remove, leave or cancel the invite. */
export const More = ({
  label,
  item,
  disabled,
  onSelect,
}: {
  label: string;
  item: string;
  disabled: boolean;
  onSelect: () => void;
}) => (
  <Menu.Root>
    <Menu.Trigger
      render={
        <Button
          variant="quiet"
          iconOnly={{ label }}
          startIcon={<Icon icon={MoreHorizontalIcon} size={16} className="text-muted" />}
        />
      }
    />
    <Menu.Popup align="end" className="w-56">
      <Menu.Item title={item} disabled={disabled} onClick={onSelect} />
    </Menu.Popup>
  </Menu.Root>
);

/** The role list, or the role as text: for a Viewer, and on your own row, since another Admin changes your role. */
export const RoleCell = ({
  member,
  readOnly,
  onRoleChange,
}: {
  member: Member;
  readOnly: boolean;
  onRoleChange: MembersHandlers['onRoleChange'];
}) => {
  if (readOnly) return <span className="text-body text-ink">{ROLE_LABEL[member.role]}</span>;
  return (
    <Select
      label={`Role for ${member.name}`}
      size="sm"
      className="w-30"
      value={member.role}
      options={ROLES}
      onValueChange={(next) => {
        if (isRole(next)) onRoleChange(member.id, next);
      }}
    />
  );
};
