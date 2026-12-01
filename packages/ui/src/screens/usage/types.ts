import type { AxisLabel, Bar, ShownState } from '#ui/data-display/index';

export type UsageTab = 'run' | 'stage' | 'model' | 'day';

/** Each limit beside its spend, all in cents; a limit is null when none is set. */
export type Budget = {
  readonly todayCents: number;
  /** The part of today that is still an estimate from live stages. */
  readonly todayEstimateCents: number;
  readonly monthCents: number;
  readonly dailyLimitCents: number | null;
  readonly monthlyLimitCents: number | null;
  readonly runLimitCents: number | null;
  /** The reader does not see every project, so the limits are not known and nothing is said of them. */
  readonly limitsHidden?: boolean | undefined;
  readonly dayOfMonth: number;
  readonly daysInMonth: number;
  /** "Nov 30". */
  readonly monthEnd: string;
  /** The ticket of a run parked at its own limit. */
  readonly parkedRun?: string | undefined;
};

export type RunCost = {
  /** The short ticket, e.g. "web#13", or the start of the run's id; it keys the row. */
  readonly ticket: string;
  /** The card's short name in the Card cell, e.g. "ENG-412". */
  readonly card: string;
  /** Muted after the title: "revision 2" or "retry", for a run that is not the card's own. */
  readonly note?: string | undefined;
  /** Where the ticket opens in its tracker, when it has an address. */
  readonly href?: string | undefined;
  readonly title: string;
  readonly project: string;
  /** When the run started: "Today 18:52", "Nov 3 08:30". */
  readonly started: string;
  readonly startedBy: string;
  readonly status: { readonly state: ShownState; readonly label?: string | undefined };
  /** "9.8M / 412K". */
  readonly tokens: string;
  readonly cents: number;
  /** Still running: the amount is an estimate until the stage ends. */
  readonly estimate: boolean;
  readonly overLimit: boolean;
};

/** A run's spend today, settled and estimated apart. */
export type LiveRun = {
  readonly ticket: string;
  readonly title: string;
  readonly stage: string;
  readonly status: { readonly state: ShownState; readonly label?: string | undefined };
  readonly settledCents: number;
  readonly estimateCents: number;
};

export type RunsView =
  | {
      readonly kind: 'top';
      readonly rows: readonly RunCost[];
      /** Where the rows are among every run of the window. */
      readonly page: { readonly index: number; readonly size: number; readonly total: number };
    }
  | {
      readonly kind: 'live';
      readonly rows: readonly LiveRun[];
      /** The settled runs not listed, together. */
      readonly rest: { readonly count: number; readonly cents: number };
    };

export type StageCost = {
  readonly name: string;
  readonly runsOn: string;
  /** "214", or "52 questions" for Chat. */
  readonly runs: string;
  readonly tokensIn: string;
  readonly tokensOut: string;
  readonly cents: number;
};

export type ModelCost = {
  readonly name: string;
  readonly runtime: string;
  readonly usedFor: string;
  readonly tokensIn: string;
  readonly tokensOut: string;
  /** "$5.10". */
  readonly perRun: string;
  readonly cents: number;
};

export type DayCost = {
  readonly key: string;
  /** "Nov 25". */
  readonly label: string;
  /** "Wednesday, Nov 25". */
  readonly long: string;
  readonly cents: number;
  readonly estimateCents: number;
};

/** One line in a side panel's list: a run held by the limit, or a run on a drilled day. */
export type CostLine = {
  readonly ticket: string;
  readonly title: string;
  readonly state: ShownState;
  /** "Parked after Implement", "Merged · Ada Park". */
  readonly detail: string;
  readonly cents: number;
};

export type UsageNotice = {
  readonly tone: 'neutral' | 'wait' | 'bad';
  readonly lead: string;
  readonly text: string;
  /** Adds "See the N runs", opening the held panel. */
  readonly showsHeld?: boolean | undefined;
  /** Adds "Raise the limit in Settings" for an Admin. */
  readonly raise?: boolean | undefined;
};

export type UsageChart = {
  readonly caption: string;
  readonly bars: readonly Bar[];
  readonly axis: readonly AxisLabel[];
  readonly max: number;
  readonly ticks: readonly number[];
  readonly limit: boolean;
  /** The columns the plot keeps: every day of the month, the ones to come left empty. */
  readonly slots?: number | undefined;
  /** Each bar opens its day. */
  readonly drill: boolean;
  /** The plot's height; the hourly chart is shorter. */
  readonly height?: number | undefined;
};

/** A run stopped at its own limit, with the same choices as the Run page. */
export type Overrun = {
  readonly ticket: string;
  readonly sub: string;
  readonly properties: readonly {
    readonly label: string;
    readonly value: string;
    readonly bad?: boolean | undefined;
  }[];
  readonly notes: readonly string[];
  readonly addLabel: string;
};

export type ExportFacts = {
  /** "This month, Nov 1 to 27, all projects". */
  readonly period: string;
  readonly stageRows: number;
  readonly dayRows: number;
  readonly columns: string;
  readonly liveStages: number;
  readonly file: string;
};

export type UsageData = {
  /** "This month" or "Today". */
  readonly range: string;
  /** "$1,846.30 · 214 runs", on the filter row. */
  readonly summary: string;
  readonly runCount: number;
  /** What the window spent, in cents, from the server's one sum, so the By stage and By day totals match the month. */
  readonly totalCents: number;
  readonly budget: Budget;
  readonly chart: UsageChart;
  readonly notice?: UsageNotice | undefined;
  /** The count each breakdown tab shows: "64" runs, "29" days, "7 stages", "3" models. */
  readonly meta: Readonly<Record<UsageTab, string>>;
  readonly runs: RunsView;
  readonly stages: readonly StageCost[];
  readonly models: readonly ModelCost[];
  readonly days: readonly DayCost[];
  readonly held?: readonly CostLine[] | undefined;
  readonly overrun?: Overrun | undefined;
  readonly export: ExportFacts;
};

export type UsagePanel =
  | { readonly kind: 'held' }
  | { readonly kind: 'run'; readonly ticket: string }
  | { readonly kind: 'day'; readonly key: string };
