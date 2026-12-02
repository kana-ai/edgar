import { EvidenceImageName } from '@edgar/core';
import { z } from 'zod';
import { Cursor, Identifier, Instant } from './fields';
import { RunState } from './runs';

/** How far a stage or step got, as the timeline shows it. */
export const TimelineState = z.enum(['done', 'live', 'failed', 'waiting', 'stopped', 'todo']);

/** A parsed timeline state. */
export type TimelineState = z.output<typeof TimelineState>;

/** The display state of each engine state, kept here so the web, the command line and the tools agree. */
export const timelineStateOf = {
  pending: 'todo',
  claimed: 'live',
  running: 'live',
  waiting: 'waiting',
  succeeded: 'done',
  failed: 'failed',
  cancelled: 'stopped',
  parked: 'stopped',
} as const satisfies Record<RunState, TimelineState>;

const Span = z.strictObject({ start: z.number().min(0), end: z.number().min(0) });

const Tag = z.strictObject({
  text: z.string().max(120),
  tone: z.enum(['muted', 'bad', 'wait', 'run', 'good']).optional(),
});

const Row = {
  id: z.string().max(64),
  label: z.string().max(200),
  state: TimelineState,
  span: Span.optional(),
  tag: Tag.optional(),
};

/** One step row; a step the engine hides never appears. */
export const TimelineStep = z.strictObject({ ...Row, kind: z.enum(['model', 'tool', 'commit']) });

/** One stage row with its steps; `label` names the stage as its workflow declares it, else "Stage" and its number. */
export const TimelineStage = z.strictObject({
  ...Row,
  number: z.number().int().min(1),
  steps: z.array(TimelineStep).max(500),
});

/** A parsed stage row. */
export type TimelineStage = z.output<typeof TimelineStage>;

/** A run's timeline: stages, and seconds since the run started. */
export const Timeline = z.strictObject({
  now: z.number().min(0),
  stages: z.array(TimelineStage).max(50),
});

/** Who paid for one model request: the requester's own key, another member's subscription (`lent`), which serves every run of the workspace, or the workspace key; a stored key names its member by email, never the key itself. */
const Payer = z.strictObject({
  kind: z.enum(['own', 'lent', 'workspace']),
  owner: z.email().max(320).optional(),
});

/** One model request a step made through EDGAR's proxy; `costMicroUsd` is its cost estimated at API list prices, null unless the reader is an Admin, and `complete` is false when the answer was cut short. */
const ModelRequest = z.strictObject({
  at: Instant,
  model: z.string().max(64),
  tokens: z.strictObject({
    input: z.number().int().min(0),
    output: z.number().int().min(0),
    cacheRead: z.number().int().min(0),
    cacheWrite: z.number().int().min(0),
  }),
  costMicroUsd: z.number().int().min(0).nullable(),
  complete: z.boolean(),
  paidBy: Payer,
});

/** The redacted end of one failed check's output, at most 60 lines and 8 KiB, as the verify step kept it. */
const CheckOutput = z.strictObject({ check: z.string().max(200), tail: z.string().max(8192) });

/** One step's properties for the detail panel; `requests` holds its latest 200 model requests, newest last, and `outputs` the end of each failed check's output of a verify step that refused. */

/** What a step produced, in plain sentences: a few lines, then a list such as the plan's paths or the review's findings, each with an optional tone. */
const Summary = z.strictObject({
  lines: z.array(z.string().max(300)).max(8),
  items: z
    .array(
      z.strictObject({
        text: z.string().max(1000),
        tone: z.enum(['good', 'bad', 'muted']).optional(),
      }),
    )
    .max(50)
    .optional(),
});

/** One step's properties for the detail panel; `requests` holds its latest 200 model requests, newest last, `costCents` its cost estimated at API list prices, null unless the reader is an Admin, `outputs` the end of each failed check's output of a verify step that refused, and `summary` what the step produced, when its output reads as one. */
export const StepDetail = z.strictObject({
  stepId: Identifier,
  name: z.string().max(200),
  kind: z.enum(['local', 'remote', 'agent', 'wait']),
  state: z.enum(['pending', 'running', 'waiting', 'succeeded', 'failed', 'cancelled']),
  attempt: z.number().int().min(0),
  ranOn: z.string().max(120).nullable(),
  startedAt: Instant.nullable(),
  tookSeconds: z.number().min(0).nullable(),
  tokens: z
    .strictObject({ input: z.number().int().min(0), output: z.number().int().min(0) })
    .nullable(),
  costCents: z.number().int().min(0).nullable(),
  requests: z.array(ModelRequest).max(200).optional(),
  outputs: z.array(CheckOutput).max(20).optional(),
  summary: Summary.optional(),
});

/** One check; the server cuts a long error output to the limit and marks the cut in the text. */
const Check = z.strictObject({
  id: z.string().max(64),
  name: z.string().max(200),
  durationSeconds: z.number().min(0),
  error: z.string().max(20000).optional(),
});

/** A run's checks, failed first; `notRun` names the project's checks that have no result, and `listed` is false when the run's project lists no checks. */
export const Checks = z.strictObject({
  failed: z.array(Check).max(200),
  passed: z.array(Check).max(200),
  notRun: z
    .array(z.strictObject({ id: z.string().max(64), name: z.string().max(200) }))
    .max(200)
    .optional(),
  listed: z.boolean().optional(),
});

/** The images a run kept as evidence, such as screenshots, in the order the providers showed them: each by the words it was shown with, or its file name, and the public name `/pub/` serves it under; `notes` are the lines the providers wrote beside them, such as why there is no image. */
export const Screenshots = z.strictObject({
  images: z
    .array(z.strictObject({ name: z.string().min(1).max(255), publicName: EvidenceImageName }))
    .max(200),
  notes: z.array(z.string().max(1000)).max(100).default([]),
});

/** The files a run changed, with lines added and removed; `truncated` says the server cut the list at its limit. */
export const Changes = z.strictObject({
  truncated: z.boolean(),
  files: z
    .array(
      z.strictObject({
        path: z.string().max(1024),
        added: z.number().int().min(0),
        removed: z.number().int().min(0),
      }),
    )
    .max(2000),
});

/** One changed file's lines; only a path the run recorded is ever answered, and `truncated` says long lines or the line count were cut. */
export const Diff = z.strictObject({
  path: z.string().max(1024),
  truncated: z.boolean(),
  lines: z
    .array(
      z.strictObject({
        kind: z.enum(['context', 'add', 'remove']),
        number: z.number().int().min(0),
        text: z.string().max(4000),
      }),
    )
    .max(20000),
});

/** One model or tool turn; the text is never shown as HTML (an agent's message may render as plain markdown elements), and `truncated` says it was cut. A tool turn also says how the call ended, how long it ran from its admission, and, when known, a redacted one-line summary of its input. */
export const Turn = z.strictObject({
  truncated: z.boolean(),
  id: z.string().max(64),
  kind: z.enum(['model', 'tool']),
  who: z.string().max(120),
  stage: z.string().max(120),
  text: z.string().max(20000),
  at: Instant,
  outcome: z.enum(['ok', 'error', 'outcome_unknown']).optional(),
  durationMs: z.number().int().min(0).optional(),
  summary: z.string().max(120).optional(),
});

/** A page of turns, oldest first. */
export const Transcript = z.strictObject({
  turns: z.array(Turn).max(200),
  nextCursor: Cursor.nullable(),
});
