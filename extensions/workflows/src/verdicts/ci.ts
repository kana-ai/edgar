import type { CheckRun, CheckVerdict } from '@edgar/core';
import { proves, type ProofCheck } from './verify';

/** How a head check reads: passed, flaky (passed after a rerun), pending, skipped (finished without running, so it proves nothing), already failing on the base, to retry, or real. */
export type CheckClass =
  | 'passed'
  | 'flaky'
  | 'pending'
  | 'skipped'
  | 'base_failing'
  | 'retry'
  | 'real';

/** A head check and its class. */
export interface ClassifiedCheck {
  readonly check: CheckRun;
  readonly kind: CheckClass;
}

/** What the CI stage reads. */
export interface CiInput {
  readonly head: readonly CheckRun[];
  /** The base commit's checks after the caller re-ran them; undefined until then, so nothing is excused. */
  readonly base: readonly CheckRun[] | undefined;
  /** Reruns already spent, by check name. */
  readonly reruns: ReadonlyMap<string, number>;
  /** How many times one check is rerun before its failure counts as real. */
  readonly maxReruns: number;
  /** Whether the repository runs CI at all. */
  readonly ci: 'expected' | 'none';
  /** The verdict of Edgar's own verify. */
  readonly verify: CheckVerdict | 'no_checks' | 'unproved';
}

/** Ready for review, on the forge's CI or, in a repository with no CI, on Edgar's verify. */
export type ReadyAction = {
  readonly kind: 'ready';
  readonly basis: 'forge' | 'edgar_verify';
  readonly flaky: readonly string[];
  readonly baseFailing: readonly string[];
};

/** What the CI stage does next. */
export type CiAction =
  | { readonly kind: 'wait' }
  | { readonly kind: 'rerun'; readonly checks: readonly string[] }
  | ReadyAction
  | {
      readonly kind: 'stop';
      readonly reason: 'real_failures' | 'unverified' | 'unproved';
      readonly failures: readonly CheckRun[];
    };

/**
 * Classifies one head check; a failed or unavailable check is excused only by a failure of the same
 * check on the re-run base, and is otherwise retried until its reruns run out.
 * @param check The head check.
 * @param input The CI input.
 * @returns The class.
 */
function classify(check: CheckRun, input: CiInput): CheckClass {
  const reruns = input.reruns.get(check.name) ?? 0;
  if (check.verdict === 'pending') return 'pending';
  if (check.verdict === 'skipped') return 'skipped';
  if (check.verdict === 'passed') return reruns > 0 ? 'flaky' : 'passed';
  const onBase = input.base?.some(
    (entry) => entry.name === check.name && entry.verdict === 'failed',
  );
  if (onBase === true) return 'base_failing';
  return reruns < input.maxReruns ? 'retry' : 'real';
}

/**
 * Decides with no CI at all: ready on a passed verify, stopped otherwise.
 * @param verify Edgar's verify verdict.
 * @returns The action.
 */
function withoutCi(verify: CiInput['verify']): CiAction {
  if (verify !== 'passed') return { kind: 'stop', reason: 'unverified', failures: [] };
  return { kind: 'ready', basis: 'edgar_verify', flaky: [], baseFailing: [] };
}

/**
 * Lists the checks of one class.
 * @param classes The classified head checks.
 * @param kind The class.
 * @returns The checks of that class, in order.
 */
function checksOf(classes: readonly ClassifiedCheck[], kind: CheckClass): CheckRun[] {
  return classes.filter((entry) => entry.kind === kind).map((entry) => entry.check);
}

/**
 * Picks the action from classified checks: a real failure stops, then reruns, then waiting; then forge checks that prove nothing, as `proves` says, such as every one failing on the base commit too, leave the decision to Edgar's verify, ready only when it passed; Edgar's own checks that ran and proved nothing stop the change as unproved even beside a passed CI; otherwise it is ready.
 * @param classes The classified head checks, never empty.
 * @param verify Edgar's verify verdict.
 * @returns The action.
 */
function actionOf(classes: readonly ClassifiedCheck[], verify: CiInput['verify']): CiAction {
  const real = checksOf(classes, 'real');
  if (real.length > 0) return { kind: 'stop', reason: 'real_failures', failures: real };
  const retry = checksOf(classes, 'retry');
  if (retry.length > 0) return { kind: 'rerun', checks: retry.map((check) => check.id) };
  if (checksOf(classes, 'pending').length > 0) return { kind: 'wait' };
  const baseFailing = checksOf(classes, 'base_failing').map((check) => check.name);
  const forge = classes.map(({ kind }): ProofCheck => ({
    verdict: kind === 'passed' || kind === 'flaky' ? 'passed' : 'failed',
  }));
  const unproved = { kind: 'stop', reason: 'unproved', failures: [] } satisfies CiAction;
  if (!proves(forge))
    return verify === 'passed'
      ? { kind: 'ready', basis: 'edgar_verify', flaky: [], baseFailing }
      : unproved;
  if (verify === 'unproved') return unproved;
  return {
    kind: 'ready',
    basis: 'forge',
    flaky: checksOf(classes, 'flaky').map((check) => check.name),
    baseFailing,
  };
}

/**
 * Classifies the head commit's checks and decides the next CI action: a head on which no check ran, none reported or each skipped, is no proof, so it waits, or once CI counts as none decides on Edgar's verify, never ready on the forge.
 * @param input The head checks, the re-run base checks, the reruns spent, whether CI exists, and verify.
 * @returns Each head check's class and the action.
 */
export function decideCi(input: CiInput): {
  readonly classes: readonly ClassifiedCheck[];
  readonly action: CiAction;
} {
  const classes = input.head.map((check) => ({ check, kind: classify(check, input) }));
  if (!classes.some((entry) => entry.kind !== 'skipped'))
    return {
      classes,
      action: input.ci === 'none' ? withoutCi(input.verify) : { kind: 'wait' },
    };
  return { classes, action: actionOf(classes, input.verify) };
}

/**
 * Tells whether a check ran its work on the commit: anything but skipped.
 * @param check The check.
 * @returns True when it ran or still runs.
 */
export function ranCheck(check: Pick<CheckRun, 'verdict'>): boolean {
  return check.verdict !== 'skipped';
}
