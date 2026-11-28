import { LoadMore, type LoadMoreProps, StatusIcon } from '#ui/data-display/index';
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
  /** The next page of checks, when there is one. */
  checksMore?: LoadMoreProps | undefined;
};

/** The doctor's checks shown so far, and Load more while there is a next page. */
const CheckList = ({ data, more }: { data: GeneralData; more: LoadMoreProps | undefined }) =>
  data.checks === undefined ? null : (
    <div className="mt-6">
      <CheckGroups checks={data.checks} />
      {more === undefined ? null : <LoadMore {...more} />}
    </div>
  );

/** The workspace's name, time zone and working hours, and facts about this deployment. */
export const GeneralSection = ({ data, editing, onOpenFiles, checksMore }: GeneralSectionProps) => {
  const name = valueOf(editing, 'workspace.name', data.name);
  const reason = reasonOf(editing, 'workspace.name');
  return (
    <>
      <PageTitle title="General" editing={editing}>
        The workspace’s name, time zone and working hours. Saved in <Mono>edgar.toml</Mono>, the
        same as <Mono>edgar config set</Mono>.
      </PageTitle>
      <Section title="Workspace">
        <Row
          label="Workspace name"
          help="Shown in Slack, email and the browser tab"
          settingKey="workspace.name"
          changed={isChanged(editing, 'workspace.name')}
          hint={editing.readOnly || reason !== undefined ? undefined : data.nameRule}
        >
          {editing.readOnly ? (
            <Value>{name}</Value>
          ) : (
            <TextSetting
              label="Workspace name"
              value={name}
              invalid={reason !== undefined}
              onChange={(next) => {
                editing.onEdit('workspace.name', next);
              }}
            />
          )}
        </Row>
        {reason === undefined ? null : (
          <Notice tone="bad" className="-mt-1.5 ps-4 pe-3 pb-3 text-[12.5px] leading-[18px]">
            {reason}
          </Notice>
        )}
        {data.timeZone === undefined ? null : (
          <Row
            label="Time zone"
            help="Days, budgets and reminders follow it"
            settingKey="workspace.time_zone"
            changed={isChanged(editing, 'workspace.time_zone')}
          >
            <Choice
              editing={editing}
              settingKey="workspace.time_zone"
              label="Time zone"
              saved={data.timeZone}
              options={data.timeZones ?? []}
            />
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
          <Row label="Version" help="The server and the CLI on this deployment">
            <Value>{data.version}</Value>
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
      <CheckList data={data} more={checksMore} />
    </>
  );
};
