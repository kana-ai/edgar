import type { DiffLine, ShownState } from '#ui/data-display/index';

/** One answer the run offers, with what speaks for and against it. */
export type AnswerOption = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly recommended?: boolean | undefined;
  readonly points?: readonly { readonly sign: '+' | '−'; readonly text: string }[] | undefined;
};

/** A part of what a question explains: a paragraph, or a log under its label. */
export type QuestionPart =
  | { readonly kind: 'prose'; readonly text: string }
  | { readonly kind: 'code'; readonly label: string; readonly lines: string };

/** A question a run asks a person. */
export type Question = {
  readonly key: string;
  readonly ticket: string;
  /** Where the ticket opens in its tracker, in a new tab. */
  readonly ticketHref?: string | undefined;
  readonly runTitle: string;
  readonly asked: string;
  /** What it asks, in one short line. */
  readonly text: string;
  /** What it explains under the question, in order. */
  readonly context: readonly QuestionPart[];
  readonly options: readonly AnswerOption[];
  /** Where this question sits among those waiting, e.g. 1 of 3. */
  readonly position: { readonly index: number; readonly total: number };
};

/** A person's answer: an option with an optional instruction beside it, or an instruction alone when the question offers no options. */
export type Answer =
  | { readonly kind: 'option'; readonly id: string; readonly text?: string | undefined }
  | { readonly kind: 'text'; readonly text: string };

/** A fact on an approval card, under its label. */
export type GateFact = {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean | undefined;
  readonly state?: ShownState | undefined;
  readonly changes?:
    | { readonly added: number; readonly removed: number; readonly files: number }
    | undefined;
};

/** An always-human gate: a merge, a production deploy, a secret. */
export type Gate = {
  readonly kind: 'merge' | 'deploy' | 'secret';
  readonly title: string;
  readonly description: string;
  readonly risk: string;
  readonly facts: readonly GateFact[];
  readonly diff?:
    | {
        readonly path: string;
        readonly added: number;
        readonly removed: number;
        readonly lines: readonly DiffLine[];
        readonly more: string;
      }
    | undefined;
  /** The quiet line above the buttons, e.g. "Reminder at 11:00 if no one answers". */
  readonly footnote: string;
};

/** How a gate was settled, folded to one block. */
export type GateResult = { readonly title: string; readonly lines: readonly string[] };
