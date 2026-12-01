import type { ShownState } from '#ui/data-display/index';
import type { Question } from '#ui/screens/decide/index';

/**
 * Text with light markup: `PLAT-409` is a reference in mono, **$16.77** is bold.
 * The model writes it this way; `parseInline` turns it into parts.
 */
export type RichText = string;

/** One row in the thread list; a run thread is named by its ticket. */
export type ThreadRow = {
  readonly ticket: string;
  readonly run: string;
  readonly state: ShownState;
  /** Overrides the chip label in the thread header, e.g. "Merged". */
  readonly label?: string | undefined;
  readonly title: string;
  /** Where the run is, or what it waits for. */
  readonly line: string;
  readonly time: string;
  readonly unread?: boolean | undefined;
};

/** Run threads that last moved on one day, under that day's label: Today, Yesterday, a weekday or a date. */
export type ThreadDay = { readonly label: string; readonly rows: readonly ThreadRow[] };

export type ThreadList = {
  readonly workspace: { readonly last: string; readonly time: string };
  /** Newest day first; inside a day, newest activity first. */
  readonly days: readonly ThreadDay[];
};

/** The workspace thread's id; a run thread's id is its ticket. */
export const WORKSPACE = 'workspace';

export type ToolCallRow = {
  readonly kind: 'file' | 'command';
  readonly name: string;
  /** "84 lines" or "exit 0". */
  readonly meta: string;
  /** A command's output, a muted line first and last. */
  readonly output?: readonly { readonly text: string; readonly muted?: boolean }[] | undefined;
};

export type ToolGroup = {
  readonly title: string;
  readonly took: string;
  readonly calls: readonly ToolCallRow[];
};

/** A cost table row: one run and what it cost. */
export type CostRow = {
  readonly state: ShownState;
  readonly run: string;
  readonly ticket: string;
  readonly text: string;
  readonly cents: number;
};

/** A plain line with an icon inside an answer: stopped, failed, offline, or a limit. */
export type StateTone = 'stopped' | 'failed' | 'offline' | 'limit';

export type Block =
  | { readonly kind: 'text'; readonly text: RichText }
  | { readonly kind: 'note'; readonly text: string }
  | {
      readonly kind: 'tool';
      readonly id: string;
      readonly summary: string;
      /** How long it took, e.g. "2s"; empty when unknown. */
      readonly took: string;
      /** A command still running: a spinner, nothing to open yet. */
      readonly running?: boolean | undefined;
      /** Shown opened, as the board's expanded frame draws it. */
      readonly open?: boolean | undefined;
      readonly groups: readonly ToolGroup[];
    }
  | { readonly kind: 'costs'; readonly rows: readonly CostRow[] }
  | { readonly kind: 'code'; readonly path: string; readonly code: string }
  | {
      readonly kind: 'state';
      readonly tone: StateTone;
      readonly lead: string;
      readonly text: string;
      readonly retry?: boolean | undefined;
    }
  | {
      readonly kind: 'question';
      readonly question: Question;
      /** Set once answered: the answer's title. */
      readonly answered?: string | undefined;
    }
  | {
      readonly kind: 'outside';
      readonly asked: string;
      readonly text: string;
      readonly decided?: 'in' | 'out' | undefined;
    };

/** When the agent read a message sent into a running turn. */
export type Receipt =
  | { readonly kind: 'read'; readonly text: string }
  | { readonly kind: 'waiting'; readonly text: string }
  | { readonly kind: 'sending'; readonly text: string };

/** An image sent with a message; `progress` below 1 while it uploads. */
export type Attachment = { readonly src: string; readonly alt: string; readonly progress: number };

export type ChatMessage =
  | {
      readonly kind: 'mine';
      readonly id: string;
      readonly text: string;
      readonly time: string;
      readonly receipt?: Receipt | undefined;
      readonly image?: Attachment | undefined;
    }
  | {
      readonly kind: 'peer';
      readonly id: string;
      readonly name: string;
      readonly meta: string;
      readonly text: string;
      readonly outside?: boolean | undefined;
      readonly receipt?: Receipt | undefined;
    }
  | {
      readonly kind: 'agent';
      readonly id: string;
      /** A role, e.g. Reviewer, or EDGAR in the workspace thread. */
      readonly name: string;
      readonly meta: string;
      readonly state?: 'writing' | 'working' | undefined;
      readonly blocks: readonly Block[];
    }
  | { readonly kind: 'divider'; readonly id: string; readonly text: string };

export type ChatThread =
  | {
      readonly kind: 'workspace';
      /** "This thread, est. **$0.38**"; left out for a person who may not see costs. */
      readonly spend?: RichText | undefined;
      readonly messages: readonly ChatMessage[];
      /** Shown on a first visit, before anything is asked. */
      readonly examples: readonly string[];
    }
  | {
      readonly kind: 'run';
      /** Where the run is, shown after the status in the header. */
      readonly line: RichText;
      readonly messages: readonly ChatMessage[];
    }
  | { readonly kind: 'expired'; readonly text: string };

/** The line on top of the composer. */
export type Banner = {
  readonly tone: 'run' | 'wait' | 'offline';
  readonly lead?: string | undefined;
  readonly text: string;
};

export type ThreadFooter =
  | {
      readonly kind: 'compose';
      readonly placeholder: string;
      readonly banner?: Banner | undefined;
      readonly draft?: string | undefined;
      /** The ⌘↵ send hint; hidden while offline or uploading. */
      readonly hint?: boolean | undefined;
      readonly caption?: string | undefined;
    }
  | { readonly kind: 'limit'; readonly placeholder: string; readonly text: RichText }
  | { readonly kind: 'finished' }
  | { readonly kind: 'viewer'; readonly text: RichText }
  | { readonly kind: 'none' };

/** Pickable in the # menu. */
export type Mention = {
  readonly group: 'Tickets' | 'Runs';
  readonly id: string;
  readonly state: ShownState;
  readonly title: string;
  readonly meta: string;
};
