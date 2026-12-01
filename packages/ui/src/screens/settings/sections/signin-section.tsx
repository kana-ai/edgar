import { StatusIcon } from '#ui/data-display/index';
import { Switch } from '#ui/field/index';
import { ACCESS_KEYS, INVITATION_DAYS, JOIN_ROLES } from '#ui/screens/settings/settings-logic';
import {
  Choice,
  type Editing,
  isChanged,
  Mono,
  PageTitle,
  Row,
  Section,
  valueOf,
} from '#ui/screens/settings/sections/settings-rows';
import type { SignInData, SignInMethod } from '#ui/screens/settings/types';

const stateLabels = {
  pass: ['succeeded', 'Working'],
  warn: ['waiting', 'Needs a look'],
  fail: ['failed', 'Not working'],
} as const satisfies Record<SignInMethod['state'], readonly [string, string]>;

const MethodRow = ({ method, place }: { method: SignInMethod; place: number }) => {
  const [icon, label] = stateLabels[method.state];
  return (
    <Row
      label={method.name}
      help={method.detail === undefined ? method.source : `${method.source} · ${method.detail}`}
      lead={
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-rule text-meta text-muted tabular-nums">
          {place}
        </span>
      }
    >
      <span className="flex items-center gap-1.5 text-body whitespace-nowrap text-ink">
        <StatusIcon state={icon} />
        {label}
      </span>
    </Row>
  );
};

export type SignInSectionProps = { data: SignInData; editing: Editing };

/** How people prove who they are, from the extensions, and who may join, from `[access]`. */
export const SignInSection = ({ data, editing }: SignInSectionProps) => {
  const role = valueOf(editing, ACCESS_KEYS.defaultRole, data.defaultRole);
  const open = role !== 'none';
  return (
    <>
      <PageTitle title="Sign-in" editing={editing}>
        How people prove who they are, and who may join. Extensions add sign-in methods; they never
        give anyone a role.
      </PageTitle>
      <Section
        title="Methods"
        description="Tried in the order of edgar.toml. The first that proves who someone is wins."
        after={
          <p className="m-0 mt-2 text-meta text-muted">
            Methods come from the extensions in <Mono>edgar.toml</Mono>. To add or remove one,
            change the file and redeploy.
          </p>
        }
      >
        {data.methods === undefined ? (
          <p className="m-0 py-2.5 text-body text-muted">
            The sign-in methods did not load. Reload the page to try again.
          </p>
        ) : (
          data.methods.map((method, index) => (
            <MethodRow key={`${method.name}-${String(index)}`} method={method} place={index + 1} />
          ))
        )}
      </Section>
      <Section title="Who can join">
        <Row
          label="Join without an invitation"
          help={
            open
              ? 'On: anyone sign-in admits joins with the role below.'
              : 'Off: only people with an invitation can join, even when sign-in admits them.'
          }
          settingKey={ACCESS_KEYS.defaultRole}
          changed={isChanged(editing, ACCESS_KEYS.defaultRole)}
        >
          <Switch
            aria-label="Join without an invitation"
            checked={open}
            disabled={editing.readOnly}
            onCheckedChange={(on: boolean) => {
              editing.onEdit(ACCESS_KEYS.defaultRole, on ? 'viewer' : 'none');
            }}
          />
        </Row>
        {open ? (
          <Row
            label="Role for people who join"
            help="Used when joining without an invitation is on."
            settingKey={ACCESS_KEYS.defaultRole}
          >
            <Choice
              editing={editing}
              settingKey={ACCESS_KEYS.defaultRole}
              label="Role for people who join"
              saved={data.defaultRole}
              options={JOIN_ROLES}
            />
          </Row>
        ) : null}
        <Row
          label="Invitations expire after"
          help="A new link can be sent at any time."
          settingKey={ACCESS_KEYS.invitationDays}
          changed={isChanged(editing, ACCESS_KEYS.invitationDays)}
        >
          <Choice
            editing={editing}
            settingKey={ACCESS_KEYS.invitationDays}
            label="Invitations expire after"
            saved={data.invitationDays}
            options={INVITATION_DAYS}
          />
        </Row>
      </Section>
    </>
  );
};
