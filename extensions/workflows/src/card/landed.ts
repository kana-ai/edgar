import { createHash } from 'node:crypto';
import {
  inBackground,
  ok,
  type CallFailure,
  type ClosedPull,
  type FilePatch,
  type Forge,
  type ProviderError,
  type Result,
} from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import type { z } from 'zod';
import type { CardPorts } from '../shared/ports';
import {
  landedLimit,
  type ChangedLines,
  type LandedPull,
  type Seen,
  type Vetted,
} from '../shared/state';
import { bounded, overlapping } from './claim';

/** How far back a pull request closed without merging still counts, in days. */
const closedDays = 30;

/** How far back triage reads merged pull requests, in days. */
const mergedDays = 7;

/** One day, in milliseconds. */
const day = 24 * 3600 * 1000;

/** The most pull requests one check reads the patches of, those that share a file with the change. */
const candidateLimit = 10;

/** A hunk header, with the first old line number. */
const hunkHeader = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/;

/** One range of base lines a patch replaces, filled while the patch is read. */
interface PatchRange {
  start: number;
  count: number;
  readonly added: string[];
}

/** Where the reading of a patch stands: the next old line number, and whether the line before was a change. */
interface PatchPosition {
  old: number;
  changing: boolean;
}

/**
 * Adds one changed line to the ranges, by the rule a run's own diff follows: a change right after another extends its range, a removed line starts a range at itself, and an added line starts an insertion after the line before it.
 * @param ranges The ranges so far; updated.
 * @param position Where the reading stands; updated.
 * @param line The changed line: removed when it starts with a minus, else added.
 */
function rangeLine(ranges: PatchRange[], position: PatchPosition, line: string): void {
  const removed = line.startsWith('-');
  const last = ranges.at(-1);
  if (!position.changing || last === undefined) {
    const start = removed ? position.old : Math.max(0, position.old - 1);
    ranges.push({ start, count: removed ? 1 : 0, added: removed ? [] : [line.slice(1)] });
  } else if (!removed) last.added.push(line.slice(1));
  else {
    if (last.count === 0) last.start = position.old;
    last.count += 1;
  }
  position.changing = true;
  if (removed) position.old += 1;
}

/**
 * Reads a file's patch into the base lines it replaces, as a run records its own change: each range with the first 16 hex characters of the sha256 of the lines it adds; a file the forge sent no patch for stands for the whole file.
 * @param file The file and its patch.
 * @returns The changed lines.
 */
export function patchLines(file: FilePatch): ChangedLines {
  if (file.patch === undefined) return { path: file.path, ranges: [] };
  const ranges: PatchRange[] = [];
  const position: PatchPosition = { old: 0, changing: false };
  for (const line of file.patch.split('\n')) {
    const hunk = hunkHeader.exec(line);
    if (line.startsWith('+') || line.startsWith('-')) {
      rangeLine(ranges, position, line);
      continue;
    }
    if (hunk !== null) position.old = Number(hunk[1]);
    else if (line.startsWith(' ')) position.old += 1;
    position.changing = false;
  }
  return {
    path: file.path,
    ranges: ranges.map(({ start, count, added }) => ({
      start,
      count,
      added:
        added.length === 0
          ? ''
          : createHash('sha256').update(added.join('\n')).digest('hex').slice(0, 16),
    })),
  };
}

/**
 * Keeps what triage and a covered run's card read of a closed pull request.
 * @param pull The pull request as the forge lists it.
 * @returns The kept pull request.
 */
function landedOf(pull: ClosedPull): LandedPull {
  return {
    title: pull.title.slice(0, 1000),
    url: pull.url,
    state: pull.state,
    ...(pull.closedBy === undefined ? {} : { closedBy: pull.closedBy }),
    paths: pull.paths.slice(0, 20),
  };
}

/**
 * Notes on the run's log why the forge could not be read, and hands the state on as it was, so the run goes on as it would without the check.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The state.
 * @param failure Why the forge could not be read.
 * @returns The state.
 */
function unread<T>(ports: CardPorts, context: StepContext, state: T, failure: ProviderError): T {
  ports.unchecked(context, { code: failure.code, message: failure.message });
  return state;
}

/**
 * Tells whether a closed pull request makes the same change as the run: it changes lines the run's change overlaps, by the claim's rules, and a merged one is not already in the run's base. A forge that serves no patches, or cannot tell whether a merge is in the base, matches nothing.
 * shortcut: the patch's line numbers are read as of the run's base, as the claim reads another run's; a commit between them that moves lines can hide or fake a match.
 * @param forge The project's forge.
 * @param state The vetted state.
 * @param own The run's changed lines.
 * @param pull The closed pull request.
 * @param signal Stops the calls.
 * @returns True when it makes the same change, or the forge's failure.
 */
async function repeats(
  forge: Forge,
  state: z.infer<typeof Vetted>,
  own: readonly ChangedLines[],
  pull: ClosedPull,
  signal: AbortSignal,
): Promise<Result<boolean, ProviderError>> {
  const { repository } = state.project;
  if (forge.patches === undefined) return ok(false);
  const read = await forge.patches(repository, pull.number, signal);
  if (!read.ok) return read;
  if (!overlapping(own, bounded(read.value.map(patchLines)))) return ok(false);
  if (pull.state === 'closed') return ok(true);
  if (pull.mergeCommit === undefined || forge.contains === undefined) return ok(false);
  const held = await forge.contains(repository, pull.mergeCommit, state.slot.base, signal);
  return held.ok ? ok(!held.value) : held;
}

/**
 * Finds the closed pull request the run's change repeats among those that change one of its files, at most 10, newest first: a merged one wins over one closed without merging.
 * @param forge The project's forge.
 * @param state The vetted state.
 * @param own The run's changed lines.
 * @param pulls The pull requests closed lately.
 * @param signal Stops the calls.
 * @returns The pull request, none, or the forge's failure.
 */
async function repeated(
  forge: Forge,
  state: z.infer<typeof Vetted>,
  own: readonly ChangedLines[],
  pulls: readonly ClosedPull[],
  signal: AbortSignal,
): Promise<Result<ClosedPull | undefined, ProviderError>> {
  const paths = new Set(own.map((file) => file.path));
  const candidates = pulls
    .filter((pull) => pull.paths.some((path) => paths.has(path)))
    .slice(0, candidateLimit);
  const matched: ClosedPull[] = [];
  for (const pull of candidates) {
    const same = await repeats(forge, state, own, pull, signal);
    if (!same.ok) return same;
    if (same.value) matched.push(pull);
  }
  return ok(matched.find((pull) => pull.state === 'merged') ?? matched[0]);
}

/**
 * Before the claim, compares the run's change with the repository's pull requests merged since the run's base and those closed without merging in the last 30 days, and keeps the one it repeats for the claim to act on. Every forge read is background work, so a low quota refuses it first; a forge that cannot list them, a rate limit or any failure to read is noted on the run's log and leaves the run as it would be without the check, never covered and never failed. A run that claimed its branch, or has no changed lines, is not checked.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The vetted state.
 * @param signal Stops the calls.
 * @returns The state, with the pull request it repeats when one does.
 */
export async function landedChecked(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Vetted>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Vetted>, CallFailure>> {
  const own = state.rounds.at(-1)?.hunks ?? [];
  const forge = ports.forges.get(state.project.mount);
  if (state.claimed === true || own.length === 0 || forge?.closedPulls === undefined)
    return ok(state);
  const background = inBackground(signal);
  const since = new Date(ports.now().getTime() - closedDays * day);
  const listed = await forge.closedPulls(state.project.repository, since, background);
  if (!listed.ok) return ok(unread(ports, context, state, listed.error));
  const found = await repeated(forge, state, own, listed.value, background);
  if (!found.ok) return ok(unread(ports, context, state, found.error));
  return ok(found.value === undefined ? state : { ...state, landed: landedOf(found.value) });
}

/**
 * The package names the card's scanner findings fix, from their fix targets written as repository|ecosystem|package, lowercased.
 * @param state The seen state.
 * @returns The names, none for a card with no targets.
 */
function packagesOf(state: z.infer<typeof Seen>): string[] {
  const { item, riders } = state.input;
  const targets = [item, ...riders].flatMap((card) => card.targets ?? []);
  return [
    ...new Set(targets.map((target) => target.split('|').at(-1)?.trim().toLowerCase() ?? '')),
  ].filter((name) => name !== '');
}

/**
 * Tells whether a pull request names a package, as a whole word of its title or of one of its paths.
 * @param pull The pull request.
 * @param name The package name, lowercased.
 * @returns True when it names it.
 */
function names(pull: ClosedPull, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const word = new RegExp(`(?:^|[^a-z0-9_-])${escaped}(?:$|[^a-z0-9_-])`, 'i');
  return word.test(pull.title) || pull.paths.some((path) => word.test(path));
}

/**
 * Before triage, reads the repository's pull requests merged in the last 7 days and closed without merging in the last 30, those that name a package the card fixes, or for a card that names none the newest, at most 10, so triage sees a change already merged or closed. The read is background work; a forge that cannot list them, a rate limit or any failure leaves the list empty, noted on the run's log, and never fails the run.
 * shortcut: a card that names no package matches by nothing it fixes, so it gets the newest; match by the paths it names once cards carry them.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The seen state.
 * @param signal Stops the call.
 * @returns The state with the pull requests.
 */
export async function recentRead(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Seen>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Seen>, CallFailure>> {
  const forge = ports.forges.get(state.project.mount);
  if (forge?.closedPulls === undefined) return ok(state);
  const now = ports.now().getTime();
  const since = new Date(now - closedDays * day);
  const listed = await forge.closedPulls(state.project.repository, since, inBackground(signal));
  if (!listed.ok) return ok(unread(ports, context, state, listed.error));
  const fresh = listed.value.filter(
    (pull) => pull.state === 'closed' || pull.closedAt.getTime() >= now - mergedDays * day,
  );
  const wanted = packagesOf(state);
  const related =
    wanted.length === 0 ? fresh : fresh.filter((pull) => wanted.some((name) => names(pull, name)));
  return ok({ ...state, recent: related.slice(0, landedLimit).map(landedOf) });
}
