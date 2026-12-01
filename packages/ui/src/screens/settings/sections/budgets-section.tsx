import { formatCents } from '#ui/data-display/index';
import { Notice } from '#ui/feedback/index';
import {
  BUDGET_KEYS,
  dollarsShown,
  dollarsWritten,
  spentShare,
} from '#ui/screens/settings/settings-logic';
import {
  type Editing,
  isChanged,
  PageTitle,
  reasonOf,
  Row,
  Section,
  TextSetting,
  Value,
  valueOf,
} from '#ui/screens/settings/sections/settings-rows';
import type { BudgetsData } from '#ui/screens/settings/types';

const LimitRow = ({
  settingKey,
  label,
  help,
  unit,
  saved,
  editing,
}: {
  settingKey: string;
  label: string;
  help: string;
  /** What the value counts, e.g. "USD a day". */
  unit: string;
  /** Dollars as edgar.toml writes them, "" when no limit is set. */
  saved: string;
  editing: Editing;
}) => {
  const value = valueOf(editing, settingKey, saved);
  const reason = reasonOf(editing, settingKey);
  return (
    <>
      <Row
        label={label}
        help={help}
        settingKey={settingKey}
        changed={isChanged(editing, settingKey)}
      >
        {editing.readOnly ? (
          <Value>{value === '' ? 'No limit' : `$${dollarsShown(value)}`}</Value>
        ) : (
          <TextSetting
            label={`${label}, US dollars`}
            prefix="$"
            suffix={unit}
            placeholder="No limit"
            value={dollarsShown(value)}
            invalid={reason !== undefined}
            className="w-60"
            onChange={(next) => {
              editing.onEdit(settingKey, dollarsWritten(next));
            }}
          />
        )}
      </Row>
      {reason === undefined ? null : (
        <Notice tone="bad" className="-mt-1.5 pb-3 text-[12.5px] leading-[18px]">
          {reason}
        </Notice>
      )}
    </>
  );
};

export type BudgetsSectionProps = { data: BudgetsData; editing: Editing };

/**
 * The workspace's spending limits for model calls, and what runs spent today against the daily one.
 * shortcut: the engine has one behaviour when the daily budget runs out, so that row is read-only; make it a choice when the engine learns another.
 */
export const BudgetsSection = ({ data, editing }: BudgetsSectionProps) => (
  <>
    <PageTitle title="Budgets" editing={editing}>
      {`Spending limits for model calls across the workspace. Times use ${data.zone}.`}
    </PageTitle>
    <Section title="Limits">
      <LimitRow
        settingKey={BUDGET_KEYS.daily}
        label="Daily budget"
        help="Resets at midnight."
        unit="USD a day"
        saved={data.daily}
        editing={editing}
      />
      <LimitRow
        settingKey={BUDGET_KEYS.monthly}
        label="Monthly budget"
        help="Resets on the 1st."
        unit="USD a month"
        saved={data.monthly}
        editing={editing}
      />
      <LimitRow
        settingKey={BUDGET_KEYS.perRun}
        label="Per-run budget"
        help="One run stops asking for model calls past this."
        unit="USD a run"
        saved={data.perRun}
        editing={editing}
      />
      <Row
        label="When the daily budget runs out"
        help="Runs already going keep going. New runs wait for the next day."
      >
        <Value>Pause new work</Value>
      </Row>
    </Section>
    {data.spentCents === undefined ? null : (
      <Section title="Today">
        <Row label="Spent" help="Across all runs since midnight">
          <Value sub={spentShare(data.spentCents, data.daily)}>
            {formatCents(data.spentCents)}
          </Value>
        </Row>
      </Section>
    )}
  </>
);
