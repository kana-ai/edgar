import { BudgetMeter, formatCents } from '#ui/data-display/index';
import { HREF } from '#ui/screens/frame/index';
import { hasLimit, monthNote, todayNote, todayTone, wholeDollars } from '#ui/screens/usage/budget';
import type { Budget } from '#ui/screens/usage/types';

export type BudgetRowProps = {
  budget: Budget;
  /** An Admin gets the way to Settings, once a limit is set; everyone else reads that limits are set in edgar.toml. */
  canChange: boolean;
  runCount: number;
  onOpenRun: (ticket: string) => void;
};

/**
 * The faint tail after a spend: "of $150", or "no limit" when none is set.
 * @param limit The limit in cents, or null.
 * @returns The tail.
 */
const limitOf = (limit: number | null): string =>
  limit === null ? 'no limit' : `of ${wholeDollars(limit)}`;

/**
 * The share of a limit spent, or no bar when no limit is set.
 * @param cents The spend.
 * @param limit The limit in cents, or null.
 * @returns The share from 0, or undefined.
 */
const shareOf = (cents: number, limit: number | null): number | undefined =>
  limit === null ? undefined : cents / limit;

/** Spend first: today and this month, each limit beside its spend when one is set, and each run's limit only when there is one. */
export const BudgetRow = ({ budget: b, canChange, runCount, onOpenRun }: BudgetRowProps) => {
  const parked = b.parkedRun;
  const runNote =
    parked === undefined ? (
      runCount === 0 ? (
        'No runs yet'
      ) : (
        'No run has reached it'
      )
    ) : (
      <>
        1 run parked at its limit:{' '}
        <button
          type="button"
          onClick={() => {
            onOpenRun(parked);
          }}
          className="cursor-pointer rounded-[4px] border-0 bg-transparent p-0 text-meta font-medium text-ink outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {parked}
        </button>
      </>
    );
  return (
    <section aria-label="Spend">
      <div className="mb-1.5 flex items-center justify-between text-meta text-muted">
        <h2 className="m-0 text-meta font-normal">Spend</h2>
        {!hasLimit(b) ? null : canChange ? (
          <a
            href={HREF.settings}
            className="rounded-[4px] text-muted no-underline outline-none hover-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
          >
            Change in Settings
          </a>
        ) : (
          <span>Limits are set in edgar.toml</span>
        )}
      </div>
      <div className="grid grid-cols-3 gap-x-8 gap-y-5 @max-lg:grid-cols-1">
        <BudgetMeter
          label="Today"
          value={formatCents(b.todayCents)}
          limit={limitOf(b.dailyLimitCents)}
          spent={shareOf(b.todayCents, b.dailyLimitCents)}
          estimate={shareOf(b.todayEstimateCents, b.dailyLimitCents)}
          tone={todayTone(b)}
          note={todayNote(b)}
        />
        <BudgetMeter
          label="This month"
          value={formatCents(b.monthCents)}
          limit={limitOf(b.monthlyLimitCents)}
          spent={shareOf(b.monthCents, b.monthlyLimitCents)}
          note={monthNote(b)}
        />
        {b.runLimitCents === null ? null : (
          <BudgetMeter
            label="Each run"
            value={wholeDollars(b.runLimitCents)}
            limit="a run"
            note={runNote}
          />
        )}
      </div>
    </section>
  );
};
