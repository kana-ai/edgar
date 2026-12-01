import { Switch } from '#ui/field/index';
import {
  EVERY_TIMES,
  FIRST_AFTER_TIMES,
  QUIET_HOURS,
  quietLabel,
  REMINDER_KEYS,
  reminderOptions,
  waitLabel,
} from '#ui/screens/settings/settings-logic';
import {
  Choice,
  type Editing,
  isChanged,
  PageTitle,
  Row,
  Section,
  valueOf,
} from '#ui/screens/settings/sections/settings-rows';
import type { RemindersData } from '#ui/screens/settings/types';

export type RemindersSectionProps = { data: RemindersData; editing: Editing };

/** When EDGAR reminds people that a run still waits on them, each on the channels they chose in Notifications. */
export const RemindersSection = ({ data, editing }: RemindersSectionProps) => {
  const enabled = valueOf(editing, REMINDER_KEYS.enabled, String(data.enabled)) === 'true';
  return (
    <>
      <PageTitle title="Reminders" editing={editing}>
        When a run waits on someone, EDGAR reminds them where they chose in Notifications.
      </PageTitle>
      <Section title="Waiting runs">
        <Row
          label="Remind people"
          settingKey={REMINDER_KEYS.enabled}
          changed={isChanged(editing, REMINDER_KEYS.enabled)}
        >
          <Switch
            aria-label="Remind people"
            checked={enabled}
            disabled={editing.readOnly}
            onCheckedChange={(on: boolean) => {
              editing.onEdit(REMINDER_KEYS.enabled, String(on));
            }}
          />
        </Row>
        <Row
          label="First reminder after"
          settingKey={REMINDER_KEYS.firstAfter}
          changed={isChanged(editing, REMINDER_KEYS.firstAfter)}
        >
          <Choice
            editing={editing}
            settingKey={REMINDER_KEYS.firstAfter}
            label="First reminder after"
            saved={data.firstAfter}
            options={reminderOptions(FIRST_AFTER_TIMES, data.firstAfter, waitLabel)}
          />
        </Row>
        <Row
          label="Then every"
          help="Until someone answers."
          settingKey={REMINDER_KEYS.every}
          changed={isChanged(editing, REMINDER_KEYS.every)}
        >
          <Choice
            editing={editing}
            settingKey={REMINDER_KEYS.every}
            label="Then every"
            saved={data.every}
            options={reminderOptions(EVERY_TIMES, data.every, waitLabel)}
          />
        </Row>
        <Row
          label="Quiet hours"
          help={`No reminders between these times, in ${data.zone}.`}
          settingKey={REMINDER_KEYS.quiet}
          changed={isChanged(editing, REMINDER_KEYS.quiet)}
        >
          <Choice
            editing={editing}
            settingKey={REMINDER_KEYS.quiet}
            label="Quiet hours"
            saved={data.quiet}
            options={reminderOptions(QUIET_HOURS, data.quiet, quietLabel)}
          />
        </Row>
      </Section>
    </>
  );
};
