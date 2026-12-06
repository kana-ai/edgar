import {
  inBackground,
  ok,
  type CallFailure,
  type ClosedPull,
  type FilePatch,
  type Forge,
  problem,
  type ProviderError,
  type Result,
} from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import type { z } from 'zod';
import type { CardPorts } from '../shared/ports';
import { errors } from '../error';
import {
  landedLimit,
  type ChangedLines,
  type LandedPull,
  type RunInput,
  type Reviewable,
  type Seen,
  type Vetted,
} from '../shared/state';
import { bounded, changeHash, likeness, type Checked, type Likeness } from './claim';
import { rootPath } from './proof';

/** How far back a pull request closed without merging still counts, in days. */
const closedDays = 30;

/** How far back triage reads merged pull requests, in days. */
const mergedDays = 7;

/** One day, in milliseconds. */
const day = 24 * 3600 * 1000;

/** The most pull requests of each state one check reads the patches of, among those that share a file with the change, newest first. */
const candidateLimit = 10;

/** A hunk header, with the first old line number. */
const hunkHeader = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/;

/** One range of base lines a patch replaces, filled while the patch is read: its first base line, how many it replaces, the line before it, its removed and added lines, and the line after it once read. */
interface PatchRange {
  start: number;
  count: number;
  readonly before: string;
  readonly removed: string[];
  readonly added: string[];
  after: string;
}

/** Where the reading of a patch stands: the next old line number, whether the line before was a change, and the last unchanged line of the hunk, empty at its start. */
interface PatchPosition {
  old: number;
  changing: boolean;
  context: string;
}

/**
 * Adds one changed line to the ranges, by the rule a run's own diff follows: a change right after another extends its range, a removed line starts a range at itself, and an added line starts an insertion after the line before it.
 * @param ranges The ranges so far; updated.
 * @param position Where the reading stands; updated.
 * @param line The changed line: removed when it starts with a minus, else added.
 */
function rangeLine(ranges: PatchRange[], position: PatchPosition, line: string): void {
  const removed = line.startsWith('-');
  const text = line.slice(1);
  const last = ranges.at(-1);
  if (!position.changing || last === undefined) {
    const start = removed ? position.old : Math.max(0, position.old - 1);
    const lines = { removed: removed ? [text] : [], added: removed ? [] : [text] };
    ranges.push({ start, count: removed ? 1 : 0, before: position.context, ...lines, after: '' });
  } else if (!removed) last.added.push(text);
  else {
    if (last.count === 0) last.start = position.old;
    last.count += 1;
    last.removed.push(text);
  }
  position.changing = true;
  if (removed) position.old += 1;
}

/**
 * Reads one unchanged line of a hunk: the range it follows, if any, takes it as the line after it.
 * @param ranges The ranges so far; updated.
 * @param position Where the reading stands; updated.
 * @param text The line, without its marker.
 */
function contextLine(ranges: PatchRange[], position: PatchPosition, text: string): void {
  const last = ranges.at(-1);
  if (position.changing && last !== undefined) last.after = text;
  position.changing = false;
  position.context = text;
  position.old += 1;
}

/**
 * Reads a file's patch into the base lines it replaces, as a run records its own change: each range named by `changeHash`; a file the forge sent no patch for stands for the whole file.
 * @param file The file and its patch.
 * @returns The changed lines.
 */
export function patchLines(file: FilePatch): ChangedLines {
  if (file.patch === undefined) return { path: file.path, ranges: [] };
  const ranges: PatchRange[] = [];
  const position: PatchPosition = { old: 0, changing: false, context: '' };
  for (const line of file.patch.split('\n')) {
    const hunk = hunkHeader.exec(line);
    if (line.startsWith('+') || line.startsWith('-')) rangeLine(ranges, position, line);
    else if (line.startsWith(' ')) contextLine(ranges, position, line.slice(1));
    else if (hunk !== null) {
      position.old = Number(hunk[1]);
      position.changing = false;
      position.context = '';
    }
  }
  return {
    path: file.path,
    ranges: ranges.map((range) => ({
      start: range.start,
      count: range.count,
      added: changeHash(range),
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
    closedAt: pull.closedAt.toISOString(),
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

/** What one check reads against: the checked state, the run's changed lines, the links of the pull requests its card's own runs opened, and the signal of its background reads. */
interface Search {
  readonly state: Checked;
  readonly own: readonly ChangedLines[];
  readonly family: ReadonlySet<string>;
  readonly signal: AbortSignal;
}

/**
 * Tells how a closed pull request's patches stand against the run's change, by `likeness`; a file the forge sent no patch for, or a forge that serves none, is unknown, which is noted on the run's log and never the same.
 * @param ports The ports.
 * @param context The step's context.
 * @param forge The project's forge.
 * @param search What the check reads against.
 * @param pull The closed pull request.
 * @returns How it stands, or the forge's failure.
 */
async function standing(
  ports: CardPorts,
  context: StepContext,
  forge: Forge,
  search: Search,
  pull: ClosedPull,
): Promise<Result<Likeness, ProviderError>> {
  const read =
    forge.patches === undefined
      ? ok([])
      : await forge.patches(search.state.project.repository, pull.number, search.signal);
  if (!read.ok) return read;
  const found =
    forge.patches === undefined ? 'unknown' : likeness(search.own, read.value.map(patchLines));
  if (found === 'unknown')
    ports.unchecked(context, problem(errors, 'error_change_unknown', { title: pull.title }));
  return ok(found);
}

/**
 * Tells whether a merged pull request is missing from the run's base, so its change came after; a forge that cannot tell, or a failure to ask, which is noted, never counts it.
 * @param ports The ports.
 * @param context The step's context.
 * @param forge The project's forge.
 * @param search What the check reads against.
 * @param pull The merged pull request.
 * @returns True only when the forge says the base lacks its merge.
 */
async function afterBase(
  ports: CardPorts,
  context: StepContext,
  forge: Forge,
  search: Search,
  pull: ClosedPull,
): Promise<boolean> {
  if (pull.mergeCommit === undefined || forge.contains === undefined) return false;
  const { repository } = search.state.project;
  const base = search.state.slot.base;
  const held = await forge.contains(repository, pull.mergeCommit, base, search.signal);
  if (held.ok) return !held.value;
  unread(ports, context, undefined, held.error);
  return false;
}

/**
 * Finds the first merged pull request, newest first, that provably makes the run's change and came after its base.
 * @param ports The ports.
 * @param context The step's context.
 * @param forge The project's forge.
 * @param search What the check reads against.
 * @param pulls The merged pull requests that share a file with the change.
 * @returns The pull request, none, or the forge's failure.
 */
async function mergedMatch(
  ports: CardPorts,
  context: StepContext,
  forge: Forge,
  search: Search,
  pulls: readonly ClosedPull[],
): Promise<Result<ClosedPull | undefined, ProviderError>> {
  for (const pull of pulls) {
    const found = await standing(ports, context, forge, search, pull);
    if (!found.ok) return found;
    if (found.value === 'same' && (await afterBase(ports, context, forge, search, pull)))
      return ok(pull);
  }
  return ok(undefined);
}

/**
 * Finds the first pull request closed without merging, newest first, that provably makes the run's change, and else the first that changed some of the same lines differently.
 * @param ports The ports.
 * @param context The step's context.
 * @param forge The project's forge.
 * @param search What the check reads against.
 * @param pulls The closed pull requests that share a file with the change, none of its card's own runs.
 * @returns The match as `landed` or the near one as `touched`, either absent, or the forge's failure.
 */
async function closedMatch(
  ports: CardPorts,
  context: StepContext,
  forge: Forge,
  search: Search,
  pulls: readonly ClosedPull[],
): Promise<Result<{ landed?: LandedPull; touched?: LandedPull }, ProviderError>> {
  let touched: LandedPull | undefined;
  for (const pull of pulls) {
    const found = await standing(ports, context, forge, search, pull);
    if (!found.ok) return found;
    if (found.value === 'same') return ok({ landed: landedOf(pull) });
    if (found.value === 'different') touched ??= landedOf(pull);
  }
  return ok(touched === undefined ? {} : { touched });
}

/**
 * Picks the pull requests a check compares: those that share a file with the change, merged after the run's base was read when it knows when, and closed without merging in the last 30 days, but for one its card's own runs opened that the forge's own account closed, at most 10 of each, newest first, the window applied first.
 * @param search What the check reads against.
 * @param pulls The pull requests the forge listed.
 * @param now The time now.
 * @returns The merged and the closed ones.
 */
function candidates(
  search: Search,
  pulls: readonly ClosedPull[],
  now: number,
): { readonly merged: readonly ClosedPull[]; readonly closed: readonly ClosedPull[] } {
  const paths = new Set(search.own.map((file) => file.path));
  const read = search.state.slot.at;
  const sharing = pulls.filter((pull) => pull.paths.some((path) => paths.has(path)));
  const merged = sharing.filter(
    (pull) =>
      pull.state === 'merged' &&
      (read === undefined || pull.closedAt.getTime() >= Date.parse(read)),
  );
  const closed = sharing.filter(
    (pull) =>
      pull.state === 'closed' &&
      pull.closedAt.getTime() >= now - closedDays * day &&
      !(search.family.has(pull.url) && pull.closedBySelf === true),
  );
  return { merged: merged.slice(0, candidateLimit), closed: closed.slice(0, candidateLimit) };
}

/**
 * Compares the run's change with the pull requests the forge listed: a merged one that provably makes it wins, then a closed one that does, else a closed one that changed some of the same lines differently; a merged one the run waited for, which makes another change, is kept as `moved`.
 * @param ports The ports.
 * @param context The step's context.
 * @param forge The project's forge.
 * @param search What the check reads against.
 * @param pulls The pull requests the forge listed.
 * @returns What the claim acts on, or the forge's failure.
 */
async function matched(
  ports: CardPorts,
  context: StepContext,
  forge: Forge,
  search: Search,
  pulls: readonly ClosedPull[],
): Promise<
  Result<{ landed?: LandedPull; touched?: LandedPull; moved?: LandedPull }, ProviderError>
> {
  const { merged, closed } = candidates(search, pulls, ports.now().getTime());
  const first = await mergedMatch(ports, context, forge, search, merged);
  if (!first.ok) return first;
  if (first.value !== undefined) return ok({ landed: landedOf(first.value) });
  const awaited = new Set((search.state.waiting?.near ?? []).map((change) => change.url));
  const moved = merged.find((pull) => awaited.has(pull.url));
  const rest = await closedMatch(ports, context, forge, search, closed);
  return rest.ok && moved !== undefined ? ok({ ...rest.value, moved: landedOf(moved) }) : rest;
}

/**
 * The earliest close a check lists: 30 days ago, or the time the run's base was read when that is earlier.
 * @param state The checked state.
 * @param now The time now.
 * @returns The time.
 */
function sinceOf(state: Checked, now: number): Date {
  const window = now - closedDays * day;
  const read = state.slot.at === undefined ? window : Date.parse(state.slot.at);
  return new Date(Math.min(window, read));
}

/**
 * Reads afresh the pull requests into the project's default branch merged since the run's base and those closed without merging in the last 30 days, and keeps on the state what `matched` finds for the step after it; after a wait for other runs that still names one it may take the list the forge kept from the last minute and reads at most 3 pages. Every forge read is background work, so a low quota refuses it first; a forge that cannot list them, a rate limit or any failure to read is noted on the run's log and leaves the run as it would be without the check, never covered and never failed. A run with no changed lines is not checked.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The checked state.
 * @param own The run's changed lines.
 * @param signal Stops the calls.
 * @returns The state, with what the step after it acts on.
 */
async function landedRead<S extends Checked>(
  ports: CardPorts,
  context: StepContext,
  state: S,
  own: readonly ChangedLines[],
  signal: AbortSignal,
): Promise<Result<S, CallFailure>> {
  const forge = ports.forges.get(state.project.mount);
  if (own.length === 0 || forge?.closedPulls === undefined) return ok(state);
  const family = await ports.family(context);
  if (!family.ok) return family;
  const { repository, defaultBranch } = state.project;
  const since = sinceOf(state, ports.now().getTime());
  const background = inBackground(signal);
  const again = (state.waiting?.near.length ?? 0) > 0;
  const request = { repository, base: defaultBranch, since, fresh: !again, pages: again ? 3 : 10 };
  const listed = await forge.closedPulls(request, background);
  if (!listed.ok) return ok(unread(ports, context, state, listed.error));
  const search = { state, own, family: new Set(family.value), signal: background };
  const found = await matched(ports, context, forge, search, listed.value);
  return ok(found.ok ? { ...state, ...found.value } : unread(ports, context, state, found.error));
}

/**
 * Before the claim, reads the pull requests merged or closed lately against the lines the last review round recorded, as `landedRead` says, and keeps for the claim what it finds. A run that claimed its branch is not checked, and a replay ends at vetting, before this step.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The vetted state.
 * @param signal Stops the calls.
 * @returns The state, with what the claim acts on.
 */
export async function landedChecked(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Vetted>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Vetted>, CallFailure>> {
  if (state.claimed === true) return ok(state);
  return landedRead(ports, context, state, state.rounds.at(-1)?.hunks ?? [], signal);
}

/**
 * Before the first review round, reads the lines the change replaces from the checkout, as a round records them, keeps them on the state, and reads the pull requests merged or closed lately against them, as `landedRead` says, for `early-overlap` to act on. A replay reads nothing, so it never meets the fix it replays.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewable state.
 * @param signal Stops the calls.
 * @returns The state, with the lines and what `early-overlap` acts on, or the failure to read the checkout.
 */
export async function earlyLanded(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Reviewable>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewable>, CallFailure>> {
  const replay = await ports.replay(context);
  if (!replay.ok || replay.value) return replay.ok ? ok(state) : replay;
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) return tree;
  const hunks = bounded(tree.value.hunks);
  return landedRead(ports, context, { ...state, hunks }, hunks, signal);
}

/**
 * The package names the card's scanner findings fix, from their fix targets written as repository|ecosystem|package, lowercased.
 * @param state The seen state.
 * @returns The names, none for a card with no targets.
 */
function packagesOf(state: z.infer<typeof Seen>): string[] {
  const { item, riders } = state.input;
  const targets = [item, ...riders].flatMap((card) => card.targets ?? []);
  return [...new Set(targets.map(packageOf))].filter((name) => name !== '');
}

/**
 * The package a fix target names, written as repository|ecosystem|package, lowercased.
 * @param target The fix target.
 * @returns The package name, empty for a target that names none.
 */
function packageOf(target: string): string {
  return target.split('|').at(-1)?.trim().toLowerCase() ?? '';
}

/**
 * Tells whether a text names a package, as a whole word.
 * @param text The text.
 * @param name The package name, lowercased.
 * @returns True when it names it.
 */
function named(text: string, name: string): boolean {
  return wordOf(name).test(text);
}

/**
 * Builds the pattern that finds a package name as a whole word, with the character before and after it.
 * @param name The package name, lowercased.
 * @returns The pattern.
 */
function wordOf(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9_-])${escaped}(?:$|[^a-z0-9_-])`, 'i');
}

/**
 * Tells whether a pull request names a package, as a whole word of its title or of one of its paths.
 * @param pull The pull request.
 * @param name The package name, lowercased.
 * @returns True when it names it.
 */
function names(pull: ClosedPull, name: string): boolean {
  return named(pull.title, name) || pull.paths.some((path) => named(path, name));
}

/**
 * Before triage, reads the pull requests into the project's default branch merged in the last 7 days and closed without merging in the last 30, those that name a package the card fixes, or for a card that names none the newest, at most 10, the window applied first, so triage sees a change already merged or closed. A replay reads none, so it never sees the fix it replays. The read is background work and may take the list the forge kept from the last minute; a forge that cannot list them, a rate limit or any failure leaves the list empty, noted on the run's log, and never fails the run.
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
  const replay = await ports.replay(context);
  if (!replay.ok || replay.value) return replay.ok ? ok(state) : replay;
  const now = ports.now().getTime();
  const { repository, defaultBranch } = state.project;
  const request = {
    repository,
    base: defaultBranch,
    since: new Date(now - closedDays * day),
    fresh: false,
    pages: 10,
  };
  const listed = await forge.closedPulls(request, inBackground(signal));
  if (!listed.ok) return ok(unread(ports, context, state, listed.error));
  const fresh = listed.value.filter(
    (pull) => pull.state === 'closed' || pull.closedAt.getTime() >= now - mergedDays * day,
  );
  const wanted = packagesOf(state);
  const related =
    wanted.length === 0 ? fresh : fresh.filter((pull) => wanted.some((name) => names(pull, name)));
  return ok({ ...state, recent: related.slice(0, landedLimit).map(landedOf) });
}

/** A version's major, minor and patch numbers, then 1 for a release and 0 for a prerelease, which comes before the release of the same numbers. */
type Version = readonly [number, number, number, number];

/**
 * Reads the first version a text names, such as 3.1.2 in `"^3.1.2",`; a missing minor or patch number reads as 0.
 * @param text The text.
 * @returns The version, or undefined when the text names none.
 */
function versionOf(text: string): Version | undefined {
  const found = /(\d+)(?:\.(\d+))?(?:\.(\d+))?(-[0-9a-z.]+)?/i.exec(text);
  if (found === null) return undefined;
  const [, major, minor, patch, pre] = found;
  return [Number(major), Number(minor ?? 0), Number(patch ?? 0), pre === undefined ? 1 : 0];
}

/**
 * Tells whether a version is at or above another.
 * @param version The version.
 * @param floor The lowest version that holds.
 * @returns True when it is at or above it.
 */
function atLeast(version: Version, floor: Version): boolean {
  const index = version.findIndex((part, at) => part !== floor[at]);
  return index === -1 || (version[index] ?? 0) > (floor[index] ?? 0);
}

/**
 * Tells whether the lines a file's patch adds set a package to a version at or above a floor: an added line names the package as a whole word and, after it, such a version, or names no version and the added line right after it gives one as `version`, as a lockfile entry does; removed and unchanged lines never count, and a file the forge sent no patch for sets nothing.
 * @param file The file and its patch.
 * @param name The package name, lowercased.
 * @param floor The version that ends the finding.
 * @returns True when an added line sets it.
 */
function setsAtLeast(file: FilePatch, name: string, floor: Version): boolean {
  const lines = (file.patch ?? '').split('\n');
  return lines.some((line, at) => {
    const match = line.startsWith('+') ? wordOf(name).exec(line.slice(1)) : null;
    if (match === null) return false;
    const next = lines[at + 1] ?? '';
    const given =
      versionOf(line.slice(1 + match.index + match[0].length)) ??
      (/^\+\s*"?version"?\s*[:=]?\s/.test(next) ? versionOf(next) : undefined);
    return given !== undefined && atLeast(given, floor);
  });
}

/**
 * Says why a pull request's files do not provably make every fix the card and the findings it carries need, or nothing when they do: each card needs fix targets, a fix version for each and the manifests it names, and the lines added to each of those manifests must set each target's package to its fix version or later, as `setsAtLeast` says.
 * @param input The run input.
 * @param files The pull request's files with their patches.
 * @returns The first reason, or undefined when every fix is made.
 */
function unfixed(input: RunInput, files: readonly FilePatch[]): string | undefined {
  const reasons = [input.item, ...input.riders].flatMap((card) => {
    const targets = card.targets ?? [];
    const manifests = (card.places ?? []).map(rootPath);
    if (targets.length === 0 || manifests.length === 0)
      return ['the card names no fix target or no manifest'];
    return targets.flatMap((target) => {
      const fix = card.fixVersions?.[target];
      const floor = versionOf(fix ?? '');
      if (fix === undefined || floor === undefined)
        return [`no fix version is known for ${target}`];
      const name = packageOf(target);
      const missed = manifests.find(
        (path) => !files.some((file) => file.path === path && setsAtLeast(file, name, floor)),
      );
      return missed === undefined
        ? []
        : [`it does not set ${name} to ${fix} or later in ${missed}`];
    });
  });
  return reasons[0];
}

/** What the check of an open pull request triage named found: its link when it makes the card's fix, or why not. */
export type OpenCheck = { readonly covering: string } | { readonly uncovered: string };

/**
 * Checks from the forge's facts that a pull request triage names as already making the card's fix does: it is in the project's own repository, open, and the lines it adds set every package the card fixes to its fix version or later in every manifest the card names, as `unfixed` says. So only a scanner card with fix targets and fix versions can be covered here; a code card never is. A replay, a forge that serves no patches, a pull request that cannot be read, and any check that does not hold leave the card as it was, with why; a temporary forge failure is returned, so the step is tried again.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The seen state.
 * @param pull The pull request triage named.
 * @param signal Stops the forge calls.
 * @returns The pull request's link when the check holds, why not otherwise, or a temporary failure.
 */
export async function openCovered(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Seen>,
  pull: { readonly repository: string; readonly number: number },
  signal: AbortSignal,
): Promise<Result<OpenCheck, CallFailure>> {
  const { repository, mount } = state.project;
  const not = (why: string) => ok({ uncovered: why });
  if (pull.repository.toLowerCase() !== repository.toLowerCase())
    return not('it is in another repository');
  const forge = ports.forges.get(mount);
  if (forge?.patches === undefined) return not("this project's forge serves no patches");
  const replay = await ports.replay(context);
  if (!replay.ok) return replay;
  if (replay.value) return not('a replay never ends this way');
  const read = await forge.pull(repository, pull.number, signal);
  if (!read.ok) return read.error.retry === 'temporary' ? read : not('it could not be read');
  if (read.value.state !== 'open') return not('it is not open');
  const files = await forge.patches(repository, pull.number, signal);
  if (!files.ok)
    return files.error.retry === 'temporary' ? files : not('its files could not be read');
  const why = unfixed(state.input, files.value);
  return why === undefined ? ok({ covering: read.value.url }) : not(why);
}
