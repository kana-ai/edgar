import { useRef } from 'react';
import { Button } from '#ui/button/index';
import { formatCents, StatusIcon } from '#ui/data-display/index';
import { Notice } from '#ui/feedback/index';
import { StateLine } from '#ui/screens/config-edit/index';
import { cn } from '#ui/styling/index';
import {
  dollarsShown,
  dollarsWritten,
  meterOf,
  type MeterTone,
} from '#ui/screens/settings/settings-logic';
import {
  Choice,
  type Editing,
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
import type { BudgetsData, Limit } from '#ui/screens/settings/types';

const FILL = { ok: 'bg-ink', wait: 'bg-wait', bad: 'bg-bad' } as const satisfies Record<
  MeterTone,
  string
>;

const Meter = ({ limit, warnAt }: { limit: Limit; warnAt: number }) => {
  const meter = meterOf(limit.spentCents, limit.limitCents, warnAt);
  return (
    <div className="flex w-44 shrink-0 flex-col gap-1.5">
      <div className="h-1.5 overflow-hidden rounded-[3px] bg-selected">
        <div
          className={cn('h-full rounded-[3px]', FILL[meter.tone])}
          style={{ width: `${Math.min(meter.percent, 100)}%` }}
        />
      </div>
      <span className="text-meta whitespace-nowrap text-muted">
        {`${limit.spentLabel} `}
        <b className="font-medium text-ink">{formatCents(limit.spentCents)}</b>
        {limit.share ? ` · ${meter.percent}%` : null}
      </span>
    </div>
  );
};

const LimitRow = ({
  limit,
  unit,
  warnAt,
  editing,
}: {
  limit: Limit;
  /** What the value counts, e.g. "USD a day". */
  unit: string;
  warnAt: number;
  editing: Editing;
}) => {
  const saved = String(Math.round(limit.limitCents / 100));
  const value = valueOf(editing, limit.key, saved);
  const reason = reasonOf(editing, limit.key);
  return (
    <>
      <Row
        label={limit.label}
        help={limit.help}
        settingKey={limit.key}
        changed={isChanged(editing, limit.key)}
      >
        <Meter limit={limit} warnAt={warnAt} />
        {editing.readOnly ? (
          <span className="w-18 text-end">
            <Value>{`$${dollarsShown(value)}`}</Value>
          </span>
        ) : (
          <TextSetting
            label={`${limit.label}, US dollars`}
            prefix="$"
            suffix={unit}
            value={dollarsShown(value)}
            invalid={reason !== undefined}
            className="w-44"
            onChange={(next) => {
              editing.onEdit(limit.key, dollarsWritten(next));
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

/** Each limit beside what was spent against it, the line near or at a limit, and what parked. */
export const BudgetsSection = ({ data, editing }: BudgetsSectionProps) => {
  const daily = useRef<HTMLDivElement>(null);
  const warnAt = Number(data.warnAt);
  const raise = () => {
    daily.current?.querySelector('input')?.select();
  };
  return (
    <>
      <PageTitle title="Budgets" editing={editing}>
        Spend comes from one ledger and is never counted twice. Limits are saved in{' '}
        <Mono>edgar.toml</Mono>.
      </PageTitle>
      {data.notice === undefined ? null : (
        <StateLine
          tone={data.notice.tone}
          lead={data.notice.lead}
          className="mt-3"
          action={
            editing.readOnly ? undefined : (
              <Button
                variant={data.notice.tone === 'bad' ? 'primary' : 'secondary'}
                onClick={raise}
              >
                Raise the daily limit
              </Button>
            )
          }
        >
          {data.notice.text}
        </StateLine>
      )}
      <Section title="Limits">
        <div ref={daily} className="contents">
          <LimitRow limit={data.daily} unit="USD a day" warnAt={warnAt} editing={editing} />
        </div>
        <LimitRow limit={data.monthly} unit="USD a month" warnAt={warnAt} editing={editing} />
        <LimitRow limit={data.perRun} unit="USD a run" warnAt={warnAt} editing={editing} />
      </Section>
      {data.parked.length === 0 ? null : (
        <Section title="Parked by the limit">
          {data.parked.map((run) => (
            <Row
              key={run.ticket}
              label={
                <>
                  <span className="font-mono text-meta font-normal text-muted">{run.ticket}</span>
                  {run.title}
                </>
              }
              help={run.source}
            >
              <span className="flex items-center gap-1.5 text-body whitespace-nowrap text-ink">
                <StatusIcon state="parked" />
                {`Parked ${run.at}`}
              </span>
            </Row>
          ))}
        </Section>
      )}
      <Section title="When spend gets close">
        <Row label="At a limit" help="Fixed for every workspace">
          <Value sub="Running work carries on to the end of its stage">New runs park</Value>
        </Row>
        <Row
          label="Warn before a limit"
          help="Goes to #eng-agents and to every Admin by email"
          settingKey="budgets.warn_at"
          changed={isChanged(editing, 'budgets.warn_at')}
        >
          <Choice
            editing={editing}
            settingKey="budgets.warn_at"
            label="Warn before a limit"
            saved={data.warnAt}
            options={data.warnOptions}
            className="w-35"
          />
        </Row>
      </Section>
    </>
  );
};
