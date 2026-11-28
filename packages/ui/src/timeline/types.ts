/** How far a stage or step got; `live` is the one running now, `todo` has not started. */
export type TimelineState = 'done' | 'live' | 'failed' | 'waiting' | 'stopped' | 'todo';

export type StepKind = 'model' | 'tool' | 'commit';

/** The colour of a tag's words; `good` also puts a tick in front, for a write that landed. */
export type TagTone = 'muted' | 'bad' | 'wait' | 'run' | 'good';

/** The words after a bar; without one, a finished span shows its duration. */
export type TimelineTag = { text: string; tone?: TagTone | undefined };

/** Seconds since the run started. */
export type Span = { start: number; end: number };

type Row = {
  id: string;
  label: string;
  state: TimelineState;
  span?: Span | undefined;
  tag?: TimelineTag | undefined;
};

export type TimelineStep = Row & { kind: StepKind };

export type TimelineStage = Row & { number: number; steps: readonly TimelineStep[] };
