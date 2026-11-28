import type {
  StepKind,
  TagTone,
  TimelineStage,
  TimelineState,
  TimelineStep,
} from '#ui/timeline/index';

/** Minutes on the canvas to seconds on the axis. */
const at = (minutes: number): number => Math.round(minutes * 60);

type Bar = readonly [start: number, end: number];

const tagOf = (text: string | undefined, tone?: TagTone) =>
  text === undefined ? undefined : { text, tone };

const step = (
  id: string,
  label: string,
  kind: StepKind,
  state: TimelineState,
  bar: Bar,
  tag?: string,
  tone?: TagTone,
): TimelineStep => ({
  id,
  label,
  kind,
  state,
  span: { start: at(bar[0]), end: at(bar[1]) },
  tag: tagOf(tag, tone),
});

const stage = (
  number: number,
  label: string,
  state: TimelineState,
  bar: Bar | undefined,
  tag?: string,
  tone?: TagTone,
  steps: readonly TimelineStep[] = [],
): TimelineStage => ({
  id: `stage-${number}`,
  number,
  label,
  state,
  span: bar === undefined ? undefined : { start: at(bar[0]), end: at(bar[1]) },
  tag: tagOf(tag, tone),
  steps,
});

/** PLAT-409, review round 2 running. */
export const AUDIT_STAGES: readonly TimelineStage[] = [
  stage(1, 'Triage', 'done', [0, 0.6], '36s · worth doing'),
  stage(2, 'Plan', 'done', [0.6, 3.2], undefined, undefined, [
    step('plan-write', 'Write the plan', 'model', 'done', [0.9, 3.2]),
  ]),
  stage(3, 'Implement', 'done', [3.2, 11.5], undefined, undefined, [
    step('impl-endpoint', 'Write the export endpoint', 'model', 'done', [3.3, 7.8]),
    step('impl-tests', 'Run the unit tests', 'tool', 'done', [7.8, 8.9]),
    step('impl-commit', 'Commit 6 files', 'commit', 'done', [8.9, 9.2]),
  ]),
  stage(4, 'Review', 'done', [11.5, 21], 'round 2', 'run', [
    step('review-1', 'Round 1: 2 notes', 'model', 'failed', [11.5, 15], 'changes asked', 'bad'),
    step('review-fix', 'Fix the 2 review notes', 'model', 'done', [15, 18.4]),
    step('review-2', 'Round 2', 'model', 'live', [18.4, 21], 'running', 'run'),
  ]),
  stage(5, 'Checks', 'todo', undefined, 'not started'),
  stage(6, 'Merge', 'todo', undefined),
];

/** PLAT-409 stopped during round 2. */
export const AUDIT_STOPPED_STAGES: readonly TimelineStage[] = AUDIT_STAGES.map((s) =>
  s.number === 4
    ? {
        ...s,
        state: 'stopped',
        tag: undefined,
        steps: s.steps.map((r) =>
          r.id === 'review-2' ? { ...r, state: 'stopped', tag: { text: 'stopped' } } : r,
        ),
      }
    : s,
);

/** WEB-77, merged after two review rounds. */
export const DATEPICKER_STAGES: readonly TimelineStage[] = [
  stage(1, 'Triage', 'done', [0, 0.5]),
  stage(2, 'Plan', 'done', [0.5, 2.5]),
  stage(3, 'Implement', 'done', [2.5, 12]),
  stage(4, 'Review', 'done', [12, 24], '2 rounds', undefined, [
    step('dp-review-1', 'Round 1: 1 note', 'model', 'failed', [12, 15.5], 'changes asked', 'bad'),
    step('dp-review-fix', 'Fix the focus order note', 'model', 'done', [15.5, 20]),
    step('dp-review-2', 'Round 2', 'model', 'done', [20, 24], 'approved'),
  ]),
  stage(5, 'Checks', 'done', [24, 34], '22 passed · #1179', undefined, [
    step('dp-safari', 'Browser tests in Safari', 'tool', 'done', [24.2, 30.5]),
  ]),
  stage(6, 'Merge', 'done', [34, 38], 'merged'),
];

/** API-29, checks failed twice. */
export const BILLING_STAGES: readonly TimelineStage[] = [
  stage(1, 'Triage', 'done', [0, 1]),
  stage(2, 'Plan', 'done', [1, 4]),
  stage(3, 'Implement', 'done', [4, 22]),
  stage(4, 'Review', 'done', [22, 31], '1 round'),
  stage(5, 'Checks', 'failed', [31, 62], 'failed twice', 'bad', [
    step('attempt-1', 'Attempt 1: queue tests', 'tool', 'failed', [31.5, 40], 'failed', 'bad'),
    step('fix-retry', 'Fix the retry count', 'model', 'done', [40, 51]),
    step('attempt-2', 'Attempt 2: queue tests', 'tool', 'failed', [51, 62], 'failed', 'bad'),
  ]),
  stage(6, 'Merge', 'todo', undefined, 'not reached'),
];

/** WEB-74, stopped at review. */
export const SCROLL_STAGES: readonly TimelineStage[] = [
  stage(1, 'Triage', 'done', [0, 0.5]),
  stage(2, 'Plan', 'done', [0.5, 3]),
  stage(3, 'Implement', 'done', [3, 14]),
  stage(4, 'Review', 'stopped', [14, 19], 'stopped'),
  stage(5, 'Checks', 'todo', undefined, 'not reached'),
  stage(6, 'Merge', 'todo', undefined),
];

/** API-27, parked while a push may or may not have landed. */
export const WEBHOOK_STAGES: readonly TimelineStage[] = [
  stage(1, 'Triage', 'done', [0, 0.4]),
  stage(2, 'Plan', 'done', [0.4, 1.5]),
  stage(3, 'Implement', 'done', [1.5, 5.5]),
  stage(4, 'Review', 'done', [5.5, 7.5], '1 round'),
  stage(5, 'Checks', 'waiting', [7.5, 9], 'parked', 'wait', [
    step('push', 'Push the branch', 'commit', 'waiting', [7.6, 8.1], 'outcome unknown', 'wait'),
  ]),
  stage(6, 'Merge', 'todo', undefined, 'not reached'),
];

/** PLAT-405, pull request #1182 waiting for approval. */
export const PAYMENTS_STAGES: readonly TimelineStage[] = [
  stage(1, 'Triage', 'done', [0, 1]),
  stage(2, 'Plan', 'done', [1, 4]),
  stage(3, 'Implement', 'done', [4, 21]),
  stage(4, 'Review', 'done', [21, 33], '2 rounds'),
  stage(5, 'Checks', 'done', [33, 38], '18 passed · #1182'),
  stage(6, 'Merge #1182', 'waiting', [38, 70], 'waiting 32m', 'wait'),
];

export const PAYMENTS_MERGED_STAGES: readonly TimelineStage[] = [
  ...PAYMENTS_STAGES.slice(0, 5),
  stage(6, 'Merge #1182', 'done', [38, 71.5], 'approved, merged'),
];

/** PLAT-405 waiting for the payments test key. */
export const PAYMENTS_SECRET_STAGES: readonly TimelineStage[] = [
  ...PAYMENTS_STAGES.slice(0, 4),
  stage(5, 'Checks', 'waiting', [33, 41], 'waiting for access', 'wait'),
  stage(6, 'Merge', 'todo', undefined),
];

/** Release api 4.2.0, waiting for the production gate. */
export const RELEASE_STAGES: readonly TimelineStage[] = [
  stage(1, 'Build', 'done', [0, 4]),
  stage(2, 'Staging', 'done', [4, 7]),
  stage(3, 'Smoke tests', 'done', [7, 11], '31 passed'),
  stage(4, 'Production', 'waiting', [11, 19], 'waiting 8m', 'wait'),
];

/** API-35, parked at its budget in review round 3. */
export const REPORTS_STAGES: readonly TimelineStage[] = [
  stage(1, 'Triage', 'done', [0, 1]),
  stage(2, 'Plan', 'done', [1, 5]),
  stage(3, 'Implement', 'done', [5, 26]),
  stage(4, 'Review', 'stopped', [26, 52], '3 rounds', undefined, [
    step('rp-review-2', 'Round 2: 3 notes', 'model', 'failed', [34, 42], 'changes asked', 'bad'),
    step('rp-review-3', 'Round 3', 'model', 'waiting', [42, 52], 'budget reached', 'wait'),
  ]),
  stage(5, 'Checks', 'todo', undefined),
  stage(6, 'Merge', 'todo', undefined),
];
