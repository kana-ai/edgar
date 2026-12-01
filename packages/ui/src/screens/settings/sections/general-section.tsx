import { StatusIcon } from '#ui/data-display/index';
import { Notice } from '#ui/feedback/index';
import { CheckGroups } from '#ui/screens/settings/sections/check-groups';
import {
  Choice,
  type Editing,
  helpOf,
  isChanged,
  Mono,
  PageTitle,
  reasonOf,
  Row,
  Section,
  TextSetting,
  Value,
  valueOf,
} from '#ui/screens/settings/sections/settings-rows';
import type { GeneralData } from '#ui/screens/settings/types';

export type GeneralSectionProps = {
  data: GeneralData;
  editing: Editing;
  onOpenFiles: () => void;
};

/** Every check of the doctor, one row per check. */
const CheckList = ({ data }: { data: GeneralData }) =>
  data.checks === undefined ? null : (
    <div className="mt-6">
      <CheckGroups checks={data.checks} />
    </div>
  );

/** The workspace's name and slug, its address and time zone, and facts about this deployment. */
export const GeneralSection = ({ data, editing, onOpenFiles }: GeneralSectionProps) => {
  const title = valueOf(editing, 'workspace.title', data.title ?? data.name);
  const reason = reasonOf(editing, 'workspace.title');
  return (
    <>
      <PageTitle title="General" editing={editing}>
        Settings for everyone in {data.title ?? data.name}. Saved in <Mono>edgar.toml</Mono>, the
        same as <Mono>edgar config set</Mono>.
      </PageTitle>
      <Section
        title="Organization"
        description="Created at first setup from the name and slug in edgar.toml."
      >
        <Row
          label="Name"
          help="Shown on EDGAR's pages"
          settingKey="workspace.title"
          changed={isChanged(editing, 'workspace.title')}
        >
          {editing.readOnly ? (
            <Value>{title}</Value>
          ) : (
            <TextSetting
              label="Name"
              value={title}
              invalid={reason !== undefined}
              onChange={(next) => {
                editing.onEdit('workspace.title', next);
              }}
            />
          )}
        </Row>
        {reason === undefined ? null : (
          <Notice tone="bad" className="-mt-1.5 pb-3 text-[12.5px] leading-[18px]">
            {reason}
          </Notice>
        )}
        <Row
          label="Slug"
          help="Names the workspace in edgar.toml and the CLI, so it never changes here"
          settingKey="workspace.name"
        >
          <Mono>{data.name}</Mono>
        </Row>
      </Section>
      <Section title="Workspace">
        {data.publicAddress === undefined ? null : (
          <Row
            label="Public address"
            help="Used in links EDGAR sends: emails, checks, pull requests. Set in .env as EDGAR_PUBLIC_URL"
          >
            <Value>{data.publicAddress ?? 'Not set'}</Value>
          </Row>
        )}
        {data.timeZone === undefined ? null : (
          <Row
            label="Default time zone"
            help="Set for the web server as EDGAR_TIME_ZONE. Members can pick their own in Preferences"
          >
            <Value>{data.timeZone}</Value>
          </Row>
        )}
        {data.workingHours === undefined ? null : (
          <Row
            label="Working hours"
            help={helpOf(editing, 'workspace.working_hours', 'Reminders wait for these hours')}
            settingKey="workspace.working_hours"
            changed={isChanged(editing, 'workspace.working_hours')}
          >
            <Choice
              editing={editing}
              settingKey="workspace.working_hours"
              label="Working hours"
              saved={data.workingHours}
              options={data.hours ?? []}
            />
          </Row>
        )}
      </Section>
      <Section title="This deployment">
        {data.version === undefined ? null : (
          <Row label="Version" help="Updates are deployed by whoever runs EDGAR for you">
            <Value>{data.version}</Value>
          </Row>
        )}
        {data.signIn === undefined ? null : (
          <Row label="Sign-in" help="Set by extensions. See Sign-in">
            <Value>{data.signIn}</Value>
          </Row>
        )}
        <Row label="Last check" help="The same checks as edgar doctor">
          <span className="flex items-center gap-1.5 text-body whitespace-nowrap text-ink">
            <StatusIcon
              state={
                data.lastCheckFailed === true
                  ? 'failed'
                  : data.lastCheckWarned === true
                    ? 'waiting'
                    : 'succeeded'
              }
            />
            {data.lastCheck}
          </span>
        </Row>
        <Row
          label="Settings files"
          help="Settings, the CLI and a text editor all change the same two files"
        >
          <button
            type="button"
            onClick={onOpenFiles}
            className="cursor-pointer rounded-[4px] border-0 bg-transparent p-0 text-body text-ink underline outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            edgar.toml · edgar.config.ts
          </button>
        </Row>
      </Section>
      <CheckList data={data} />
    </>
  );
};
