import { Switch } from '#ui/field/index';
import {
  Choice,
  type Editing,
  isChanged,
  labelOf,
  PageTitle,
  Row,
  Section,
  TextSetting,
  Value,
  valueOf,
} from '#ui/screens/settings/sections/settings-rows';
import type { GeneralData, RemindersData } from '#ui/screens/settings/types';

export type RemindersSectionProps = {
  data: RemindersData;
  /** Working hours live on General; the outside-hours row names them. */
  general: GeneralData;
  editing: Editing;
};

/** Where reminders go and when, with a worked example of the outside-hours rule. */
export const RemindersSection = ({ data, general, editing }: RemindersSectionProps) => {
  const channel = valueOf(editing, 'reminders.slack_channel', data.slackChannel);
  const email = valueOf(editing, 'reminders.email', String(data.email)) === 'true';
  return (
    <>
      <PageTitle title="Reminders" editing={editing}>
        There is no notifications panel: Home’s Waiting on you is the inbox. When something waits
        too long, EDGAR reminds in Slack and by email.
      </PageTitle>
      <Section
        title="Where and when"
        after={<p className="m-0 mt-3 text-body text-muted">{data.example}</p>}
      >
        <Row
          label="Slack channel"
          help="Reminders and run notes go here"
          settingKey="reminders.slack_channel"
          changed={isChanged(editing, 'reminders.slack_channel')}
        >
          {editing.readOnly ? (
            <Value>{channel}</Value>
          ) : (
            <TextSetting
              label="Slack channel"
              value={channel}
              onChange={(next) => {
                editing.onEdit('reminders.slack_channel', next);
              }}
            />
          )}
        </Row>
        <Row
          label="Email"
          help="To each person, at the address they sign in with"
          settingKey="reminders.email"
          changed={isChanged(editing, 'reminders.email')}
        >
          <Switch
            aria-label="Email reminders"
            checked={email}
            disabled={editing.readOnly}
            onCheckedChange={(on: boolean) => {
              editing.onEdit('reminders.email', String(on));
            }}
          />
        </Row>
        <Row
          label="Remind after"
          help="How long a question or approval waits first"
          settingKey="reminders.after"
          changed={isChanged(editing, 'reminders.after')}
        >
          <Choice
            editing={editing}
            settingKey="reminders.after"
            label="Remind after"
            saved={data.after}
            options={data.afterOptions}
            className="w-35"
          />
        </Row>
        <Row
          label="Outside working hours"
          help={`Set on General: ${labelOf(general.hours ?? [], general.workingHours ?? '')}`}
          settingKey="reminders.outside_hours"
        >
          <Value>{data.outsideHours}</Value>
        </Row>
      </Section>
    </>
  );
};
