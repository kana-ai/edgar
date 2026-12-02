import type {
  ChangedFile,
  Check,
  DiffLine,
  LogStage,
  ShownState,
  TileTone,
  Turn,
} from '#ui/data-display/index';
import type { StageProgress } from '#ui/screens/summary/index';
import type { TimelineStage } from '#ui/timeline/index';

/** What the header offers for the run's state. */
export type RunAction = 'stop' | 'share' | 'rerun' | 'retry' | 'resume' | 'cancel';

export type RunTab = 'timeline' | 'changes' | 'checks' | 'screenshots' | 'transcript';

/** A stage to retry from, with what that choice keeps. */
export type RetryChoice = {
  readonly stage: number;
  readonly title: string;
  readonly description: string;
  readonly recommended?: boolean | undefined;
};

export type RunMetric =
  | {
      readonly label: string;
      readonly value: string;
      readonly suffix?: string | undefined;
      readonly tone?: 'bad' | undefined;
    }
  | {
      readonly label: string;
      readonly changes: {
        readonly added: number;
        readonly removed: number;
        readonly files: number;
      };
    };

/** A piece of the run's meta line: plain words, or a link to another page; an `external` one opens in a new tab. */
export type MetaPart =
  | string
  | { readonly text: string; readonly href: string; readonly external?: boolean | undefined };

export type StepMark = 'model' | 'tool' | 'test' | 'alert' | 'branch';

export type WellLine = { readonly text: string; readonly tone?: 'muted' | 'bad' | undefined };

/** One entry of a list block, e.g. a finding the review upheld. */
export type ListItem = {
  readonly text: string;
  readonly tone?: 'good' | 'bad' | 'muted' | undefined;
};

export type StepProperty = {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean | undefined;
  /** A status mark in front of the value, e.g. waiting for the tracker. */
  readonly state?: ShownState | undefined;
};

/** A block in the step panel, under its properties. */
export type StepBlock =
  | {
      readonly kind: 'well';
      readonly label: string;
      readonly lines: readonly WellLine[];
      readonly copy: boolean;
      /** The end of a log: the well opens on its last line. */
      readonly end?: boolean | undefined;
    }
  | {
      readonly kind: 'text';
      /** Bold words in front, e.g. "What to do:". */
      readonly lead?: string | undefined;
      readonly text: string;
      /** A part of `text` that links out. */
      readonly link?: { readonly text: string; readonly href: string } | undefined;
      readonly quiet?: boolean | undefined;
    }
  | { readonly kind: 'list'; readonly items: readonly ListItem[] }
  | {
      readonly kind: 'actions';
      readonly actions: readonly {
        readonly id: string;
        readonly label: string;
        readonly primary?: boolean | undefined;
      }[];
    };

/** Who paid for one model request: the requester's own key, another member's subscription (`lent`), or the workspace; `owner` is the email of the member whose key paid. */
export type RequestPayer = {
  readonly kind: 'own' | 'lent' | 'workspace';
  readonly owner?: string | undefined;
};

/** One model request a step made through EDGAR's proxy; `costMicroUsd` is left out for a person who may not see costs, and `complete` is false when the answer was cut short. */
export type StepRequest = {
  readonly time: string;
  readonly model: string;
  readonly tokens: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
  };
  readonly costMicroUsd?: number | undefined;
  readonly complete: boolean;
  readonly paidBy: RequestPayer;
};

/** What the side panel shows for one stage or step. */
export type StepDetail = {
  readonly tile: { readonly tone: TileTone; readonly mark: number | StepMark };
  readonly title: string;
  readonly sub: string;
  readonly status?: { readonly state: ShownState; readonly label?: string | undefined } | undefined;
  readonly properties: readonly StepProperty[];
  readonly blocks: readonly StepBlock[];
  /** Its model requests, newest last; absent shows no Requests tab, empty shows the tab with its empty state. */
  readonly requests?: readonly StepRequest[] | undefined;
};

/** One run, as its page shows it. */
export type RunPage = {
  readonly id: string;
  readonly ticket: string;
  /** Where the ticket opens in its tracker, in a new tab. */
  readonly ticketHref?: string | undefined;
  readonly title: string;
  readonly status: { readonly state: ShownState; readonly label?: string | undefined };
  /** After the ticket: who started it, when, how it ended. */
  readonly meta: readonly MetaPart[];
  readonly metrics: readonly RunMetric[];
  readonly actions: readonly RunAction[];
  /** The stages Retry offers, the recommended one first. */
  readonly retry?: readonly RetryChoice[] | undefined;
  /** What Stop says stops and what stays. */
  readonly stopNote: string;
  readonly stages: readonly TimelineStage[];
  /** Seconds since start, for a live run. */
  readonly now?: number | undefined;
  readonly steps: Readonly<Record<string, StepDetail>>;
  /** The model requests of the steps that loaded them, by step id. */
  readonly requests?: Readonly<Record<string, readonly StepRequest[]>> | undefined;
  /** More blocks of the steps that loaded them, such as a failed check's output, by step id; they show after the panel's own. */
  readonly blocks?: Readonly<Record<string, readonly StepBlock[]>> | undefined;
  /** The counts after the tab names. */
  readonly counts: {
    readonly changes?: string | undefined;
    readonly checks?: string | undefined;
    readonly screenshots?: string | undefined;
  };
  readonly changes?:
    | {
        readonly files: readonly ChangedFile[];
        readonly lines: Readonly<Record<string, readonly DiffLine[]>>;
        readonly note?: string | undefined;
      }
    | undefined;
  /** `notRun` are the project's checks with no result; `listed` is false when the project lists none. */
  readonly checks?:
    | {
        readonly failed: readonly Check[];
        readonly passed: readonly Check[];
        readonly notRun?: readonly Check[] | undefined;
        readonly listed?: boolean | undefined;
      }
    | undefined;
  /** What was written beside the run's images, such as why there is none. */
  readonly screenshotNotes?: readonly string[] | undefined;
  /** The images the run kept, such as screenshots: each by the words it was shown with and the address it is served at. */
  readonly screenshots?: readonly { readonly name: string; readonly src: string }[] | undefined;
  readonly transcript?:
    | {
        readonly turns: readonly Turn[];
        readonly note?: string | undefined;
        /** What is known of each stage the turns name: how far it got and how long it took. */
        readonly stages?: Readonly<Record<string, LogStage>> | undefined;
      }
    | undefined;
  /** The tabs whose data did not load, each with why in plain words; each offers Try again instead of its empty text. */
  readonly failed?: readonly { readonly tab: RunTab; readonly cause: string }[] | undefined;
  /** A run waiting for a worker shows its place in line instead of tabs. */
  readonly queue?:
    | { readonly lead: string; readonly text: string; readonly stages: StageProgress }
    | undefined;
};
