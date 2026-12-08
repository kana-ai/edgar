import {
  diffHeaderPath,
  err,
  ok,
  operationId,
  problem,
  type CallFailure,
  type ReviewNote,
  type ReviewLevel,
  type ReviewRequest,
  type Result,
} from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import { bounded } from '../card/checks';
import { evidenceLines } from '../card/body';
import { forgeOf } from '../card/push';
import { segments } from '../card/review';
import { collectSeconds } from '../card/catalog';
import { collected, unread } from '../card/collect';
import { carried } from '../shared/reply';
import { code, outsideText, plain } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { stop, type Finding, type Reviewed } from '../shared/state';
import { outsideFindings } from '../verdicts/review';
import { askIds, doneText, unreadText } from './answers';
import { planOf, type ReviewPlan } from './plan';
import { Opened, type Posted, type ReviewedPull } from './state';

/** The lines of one hunk on the new side of a diff, first to last. */
interface Span {
  readonly start: number;
  readonly end: number;
}

/** A hunk's header, with its new side's first line and line count. */
const hunkHeader = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/**
 * Reads the new side of each hunk of a diff as git prints it, by the path the change leaves, decoded when git quoted it; a deleted file has none, so no finding on it becomes a note.
 * @param text The diff.
 * @returns The new side's line spans of each path's hunks.
 */
function hunksOf(text: string): ReadonlyMap<string, readonly Span[]> {
  const hunks = new Map<string, Span[]>();
  let path: string | undefined;
  let header = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      path = undefined;
      header = true;
    } else if (header && line.startsWith('+++ ')) {
      path = diffHeaderPath(line);
      header = false;
    } else if (path !== undefined && line.startsWith('@@ ')) {
      const [, first = '0', count = '1'] = hunkHeader.exec(line) ?? [];
      const start = Number(first);
      const spans = hunks.get(path) ?? [];
      spans.push({ start, end: start + Number(count) - 1 });
      hunks.set(path, spans);
    }
  }
  return hunks;
}

/**
 * Tells whether a finding can be a note on the pull request's head: it names lines, its file reads the same at the head as in the checkout, since the base did not touch it, and its lines lie inside one hunk of the change.
 * @param finding The finding.
 * @param hunks The change's hunks by path.
 * @param moved The paths whose checkout differs from the pull request's head.
 * @returns True when the finding goes on its lines.
 */
function onLines(
  finding: z.infer<typeof Finding>,
  hunks: ReadonlyMap<string, readonly Span[]>,
  moved: ReadonlySet<string>,
): boolean {
  const { line } = finding;
  if (line === undefined || moved.has(finding.path)) return false;
  return (hunks.get(finding.path) ?? []).some(
    (span) => span.start <= line.start && line.end <= span.end,
  );
}

/**
 * Names a finding with its weight, in bold, as `**F1 · major**`; a finding with no severity, such as one the bouncer found itself, reads as major.
 * @param finding The finding.
 * @returns The label.
 */
function findingLabel(finding: z.infer<typeof Finding>): string {
  return `**${finding.id} · ${finding.severity ?? 'major'}**`;
}

/**
 * Names where a finding is: its path, with its lines when it names them, in a code span.
 * @param finding The finding.
 * @returns The place.
 */
function placeOf(finding: z.infer<typeof Finding>): string {
  const { line } = finding;
  if (line === undefined) return code(finding.path);
  const lines = line.start === line.end ? `${line.start}` : `${line.start}-${line.end}`;
  return code(`${finding.path}:${lines}`);
}

/**
 * Counts things in plain words, with the plural a count needs.
 * @param count How many.
 * @param one The word for one.
 * @param many The word for more.
 * @returns The count and word, such as "2 suggestions".
 */
function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * The review's first line: the head it read, then how many findings of each weight, or that it found nothing.
 * @param head The pull request's head commit.
 * @param findings The findings.
 * @returns The line.
 */
function headingOf(head: string, findings: readonly z.infer<typeof Finding>[]): string {
  const weight = (severity: string) =>
    findings.filter((finding) => (finding.severity ?? 'major') === severity).length;
  const parts = [
    counted(weight('blocker'), 'blocker', 'blockers'),
    counted(weight('major'), 'major', 'major'),
    counted(weight('minor'), 'minor', 'minor'),
    counted(weight('suggestion'), 'suggestion', 'suggestions'),
  ].filter((part) => !part.startsWith('0 '));
  const said = parts.length === 0 ? 'nothing to change' : parts.join(', ');
  return `Reviewed ${head.slice(0, 7)}: ${said}.`;
}

/**
 * Says how one of Edgar's checks that failed on the pull request ran on the base branch: the same failure, so it was failing there already, or another failure, so the environment it runs in is broken; nothing for one that fails only on the pull request, or a check on the forge.
 * @param check The check's result.
 * @returns The words after its verdict.
 */
function baseNote(check: {
  readonly name: string;
  readonly failsOnBase?: true | undefined;
  readonly failsOnBaseDifferently?: true | undefined;
}): string {
  if (check.failsOnBase === true) return ', fails on the base branch too';
  return check.failsOnBaseDifferently === true
    ? ', fails without this change too: the check environment'
    : '';
}

/**
 * Names the checks that did not pass on the pull request, Edgar's own on the checkout, each with how it ran on the base branch, and the forge's on its head, apart from those still running when it reviewed, which have no verdict yet.
 * @param state The reviewed state.
 * @returns The sentences, none when every check passed.
 */
function failingLine(state: z.infer<typeof Reviewed>): string[] {
  const unpassed = [
    ...state.verify.checks.filter((check) => check.verdict !== 'passed'),
    ...(state.context?.checks ?? []),
  ];
  const failed = unpassed
    .filter((check) => check.verdict !== 'pending')
    .map((check) => `${code(check.name)} (${check.verdict}${baseNote(check)})`);
  const running = unpassed
    .filter((check) => check.verdict === 'pending')
    .map((check) => code(check.name));
  return [
    ...(failed.length === 0 ? [] : [`These checks did not pass: ${failed.join(', ')}.`]),
    ...(running.length === 0
      ? []
      : [`These checks had not finished when I reviewed: ${running.join(', ')}.`]),
  ];
}

/** What a review says besides its findings: the address its kept images are linked under, the mark after each finding once a fix ran, the sentences after the list, whether a question about the open findings follows it, and the commit it read, when that is no longer the head it is posted on. */
interface Said {
  readonly publicAddress?: string | null;
  readonly marks?: ReadonlyMap<string, string>;
  readonly lines: readonly string[];
  readonly asking: boolean;
  readonly reviewed?: string;
}

/** A finding as a review posts it: whether it goes on its lines, and whether it is still open. */
interface Entry {
  readonly finding: z.infer<typeof Finding>;
  readonly note: boolean;
  readonly open: boolean;
}

/**
 * The review's own text: its heading, every finding with where it is and, after a fix, whether it is fixed or open, whether or not it is also a note, the sentences given, the checks that did not pass, and where to answer when a question follows, or, after a fix, that the review is done; a review that could not read the change says why.
 * @param state The reviewed state.
 * @param head The commit the review read.
 * @param findings The posted findings.
 * @param said What the review says besides its findings.
 * @returns The text.
 */
function reviewBody(
  state: z.infer<typeof Reviewed>,
  head: string,
  findings: readonly Entry[],
  said: Said,
): string {
  const pictures = evidenceLines(state.evidence ?? [], said.publicAddress ?? null).filter(
    (line) => line !== '',
  );
  const unread = state.rounds.at(-1)?.unreviewed ?? null;
  if (unread !== null)
    return [`I could not review ${head.slice(0, 7)}: ${plain(unread)}`, ...failingLine(state)].join(
      '\n\n',
    );
  const all = findings.map((entry) => entry.finding);
  const listed = all.map((finding) => {
    const mark = said.marks?.get(finding.id);
    const after = mark === undefined ? '' : ` ${mark}`;
    return `- ${findingLabel(finding)} ${placeOf(finding)} ${plain(finding.summary)}${after}`;
  });
  const last =
    said.marks === undefined
      ? 'Tell me in a reply to my question below which of these I should apply.'
      : 'Tell me in a reply to my question below which of the open ones I should apply.';
  const ending = said.asking ? [last] : said.marks === undefined ? [] : [doneText];
  return [
    headingOf(head, all),
    ...(listed.length === 0 ? [] : [listed.join('\n')]),
    ...said.lines,
    ...failingLine(state),
    ...pictures,
    ...ending,
  ].join('\n\n');
}

/**
 * A note's text: the finding's label and summary, then why, each escaped; its suggestion goes beside it as data.
 * @param finding The finding.
 * @returns The text.
 */
function noteBody(finding: z.infer<typeof Finding>): string {
  const head = `${findingLabel(finding)} ${plain(finding.summary)}`;
  return finding.why === undefined ? head : `${head}\n\n${plain(finding.why)}`;
}

/**
 * Builds the request of the review: every finding in its text, and a note for each open one that lies on lines of the change, asking for changes while an open one is a blocker.
 * @param state The reviewed state.
 * @param head The pull request's head commit.
 * @param findings The findings, numbered, with whether each goes on its lines and is open.
 * @param said What the review says besides its findings.
 * @returns The review, without its repository, pull request and operation.
 */
function requestOf(
  state: z.infer<typeof Reviewed>,
  head: string,
  findings: readonly Entry[],
  said: Said,
): Pick<ReviewRequest, 'commit' | 'verdict' | 'body' | 'notes'> {
  const notes: ReviewNote[] = findings.flatMap(({ finding, note }) =>
    !note || finding.line === undefined
      ? []
      : [
          {
            path: finding.path,
            start: finding.line.start,
            end: finding.line.end,
            body: noteBody(finding),
            ...(finding.suggestion === undefined ? {} : { suggestion: finding.suggestion }),
          },
        ],
  );
  const blocker = findings.some((entry) => entry.open && entry.finding.severity === 'blocker');
  return {
    commit: head,
    verdict: blocker ? 'changes' : 'comment',
    body: reviewBody(state, said.reviewed ?? head, findings, said),
    notes,
  };
}
/**
 * Reads the hunks of the change and the paths whose checkout differs from the pull request's head or from the commit the review read, all from the checkout's whole diff, never the reviewer's cut one, so a note only goes on lines the forge shows as the review read them.
 * @param ports The ports.
 * @param state The reviewed state.
 * @param commits The pull request's head commit and the commit the review read.
 * @param signal Stops the reads.
 * @returns The diff, its hunks and the moved paths, or the failure.
 */
async function linesOf(
  ports: CardPorts,
  state: z.infer<typeof Reviewed>,
  commits: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<
  Result<
    {
      readonly text: string;
      readonly hunks: ReadonlyMap<string, readonly Span[]>;
      readonly moved: ReadonlySet<string>;
    },
    CallFailure
  >
> {
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) return tree;
  const moved = new Set<string>();
  for (const commit of commits) {
    const at = await ports.tree({ path: state.slot.path, base: commit }, signal);
    if (!at.ok) return at;
    for (const path of at.value.changed) moved.add(path);
  }
  const { text } = tree.value;
  return ok({ text, hunks: hunksOf(text), moved });
}

/** A review as the forge posted it: its id, link and findings, each with its note's id when it went on lines, and the change's diff it read. */
interface Sent {
  readonly id: string;
  readonly url: string;
  readonly findings: Posted['review']['findings'];
  readonly diff: Posted['diff'];
}

/**
 * Posts the review on the pull request's head that the run checked out, once per run: every finding in its text, and each open one also on its lines when the forge shows them there and the checkout's file reads as at that head, so a file a fix changed gets no note. Only a finding sent as a note is paired with a placed note, by path, first and last line, in order.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state, with the pull request.
 * @param findings The numbered findings, and which are still open.
 * @param said What the review says besides its findings.
 * @param signal Stops the reads and the post.
 * @returns The posted review, or the failure.
 */
async function sent(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Reviewed> & { readonly pull: z.infer<typeof ReviewedPull> },
  findings: {
    readonly all: readonly z.infer<typeof Finding>[];
    readonly open: ReadonlySet<string>;
  },
  said: Said,
  signal: AbortSignal,
): Promise<Result<Sent, CallFailure>> {
  const { pull } = state;
  const { mount, repository } = state.project;
  const forge = forgeOf(ports, mount);
  if (!forge.ok) return forge;
  if (forge.value.review === undefined)
    return err(
      stop(problem(errors, 'error_forge_review_unsupported', { mount, number: pull.number })),
    );
  const reviewed = said.reviewed ?? pull.head;
  const read = await linesOf(ports, state, new Set([pull.head, reviewed]), signal);
  if (!read.ok) return read;
  const entries = findings.all.map((finding) => {
    const open = findings.open.has(finding.id);
    return { finding, open, note: open && onLines(finding, read.value.hunks, read.value.moved) };
  });
  const request = requestOf(state, pull.head, entries, {
    ...said,
    publicAddress: ports.publicAddress,
  });
  const operation = operationId(`${context.runId}:review`, 0);
  const review = await forge.value.review(
    { ...request, repository, pull: pull.number, operationId: operation },
    signal,
  );
  if (!review.ok) return review;
  const placed = [...review.value.notes];
  const kept = entries.map(({ finding, note }) => {
    const { line } = finding;
    const at =
      !note || line === undefined
        ? -1
        : placed.findIndex(
            (entry) =>
              entry.path === finding.path && entry.start === line.start && entry.end === line.end,
          );
    const [found] = at === -1 ? [] : placed.splice(at, 1);
    return found === undefined ? finding : { ...finding, note: found.id };
  });
  const { id, url } = review.value;
  return ok({ id, url, findings: kept, diff: bounded(read.value.text) });
}

/**
 * Numbers the last round's upheld findings, those only a person can check last, and splits the others by the level the pull request's author picked, read now, and the rails into those it fixes at once, those it asks about, and those in files the pull request does not change, which it only reports.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state, with the pull request.
 * @returns Every finding with its id, and the plan, or the failure.
 */
async function planned(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Reviewed> & { readonly pull: z.infer<typeof ReviewedPull> },
): Promise<
  Result<
    { readonly all: z.infer<typeof Finding>[]; readonly plan: ReturnType<typeof planOf> },
    CallFailure
  >
> {
  const last = state.rounds.at(-1);
  const upheld = [...(last?.upheld ?? []), ...(last?.personChecks ?? [])];
  const all = upheld.map((finding, index) => ({ ...finding, id: `F${index + 1}` }));
  const level = await levelOf(ports, context, state);
  if (!level.ok) return level;
  const rails = {
    root: state.slot.path,
    protected: state.project.protected,
    changed: changedOf(state),
  };
  const fixable = all.filter((finding) => finding.personCheck !== true);
  return ok({ all, plan: planOf(fixable, level.value, rails) });
}

/**
 * Takes the evidence, such as screenshots, of the pull request for a review posted at once, which shows it, at the head the run checked out. A review that fixes first takes it once, after its push; a pull request a run of a card holds takes none, since that run shows its own.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @param signal Stops the providers.
 * @returns The state with each provider's entry, or the state as it was, or the failure.
 */
export async function reviewCollected(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Reviewed>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewed>, CallFailure>> {
  if (ports.evidence.size === 0 || state.evidence !== undefined) return ok(state);
  const opened = await carried(ports, context, 'checked-out', Opened);
  if (!opened.ok) return opened;
  const { pull } = opened.value;
  const held = await ports.pullHeld(context, pull.url);
  if (!held.ok) return ok({ ...state, evidence: unread(ports, context, held.error) });
  if (held.value) return ok(state);
  const level = await levelOf(ports, context, state);
  if (!level.ok) return level;
  const read = { ...state, reviewLevel: level.value };
  const made = await planned(ports, context, { ...read, pull });
  if (!made.ok) return made;
  if (made.value.plan.fix.length > 0) return ok(read);
  return collected(ports, context, read, signal, collectSeconds, pull.head);
}

/**
 * Names every file the pull request changes against its base, the only ones a fix on the author's branch may touch: the checkout's whole list, never the plan's, which keeps only its first 200; a pull request stored before the list was kept has the plan's.
 * @param state The reviewed state, with the pull request.
 * @returns The paths.
 */
function changedOf(
  state: z.infer<typeof Reviewed> & { readonly pull: z.infer<typeof ReviewedPull> },
): Set<string> {
  return new Set(state.pull.changed.length > 0 ? state.pull.changed : state.plan.paths);
}

/**
 * Says what the review found that it does not change on the author's branch: the upheld findings in files the pull request does not change, by id, those on a protected path the author's level does not ask about, by id, and the real defects the bouncer dropped as outside the change, so none goes unsaid.
 * @param all The numbered findings.
 * @param plan The ids of the findings in files the pull request does not change, and of those on a protected path left as found.
 * @param state The reviewed state, with the review rounds.
 * @returns The paragraphs, none when there is nothing to say.
 */
function foundText(
  all: readonly z.infer<typeof Finding>[],
  plan: Pick<ReviewPlan, 'outside' | 'guarded'>,
  state: z.infer<typeof Reviewed>,
): string[] {
  const named = all.filter((finding) => plan.outside.includes(finding.id) && !finding.personCheck);
  const ids = named.map((finding) => finding.id).join(', ');
  const kept = plan.guarded.join(', ');
  return [
    ...(plan.guarded.length === 0
      ? []
      : [
          `${kept} ${plan.guarded.length === 1 ? 'is' : 'are'} on a path this project marks protected, so I left ${plan.guarded.length === 1 ? 'it' : 'them'} for you as found.`,
        ]),
    ...(named.length === 0
      ? []
      : [
          `${ids} ${named.length === 1 ? 'is' : 'are'} in code this pull request calls but does not change, so I did not change ${named.length === 1 ? 'it' : 'them'} on your branch.`,
        ]),
    ...outsideText(outsideFindings(state)),
  ];
}

/**
 * Reads the review level of the pull request's author once: the one the state kept, else the member's own now.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @returns The level, or the failure.
 */
async function levelOf(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Reviewed>,
): Promise<Result<ReviewLevel, CallFailure>> {
  if (state.reviewLevel !== undefined) return ok(state.reviewLevel);
  return ports.reviewLevel(context, state.input.item.authorId);
}

/**
 * Plans the review once per run: the last round's upheld findings, those only a person can check last, numbered F1, F2 and on, which are posted open and never fixed or asked about, the rest split by the level the pull request's author picked, read once, and the rails into those it fixes at once and those it asks about. With a finding to fix, nothing is posted yet: the fix runs first, and the review is posted after it with what it fixed. With none, the review is posted now, every finding open; a review with no finding only comments. It never approves. A forge that cannot post a review stops the run before any fix.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @param signal Stops the reads and the post.
 * @returns The state with the planned or posted review, or the failure.
 */
export async function posted(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Reviewed>,
  signal: AbortSignal,
): Promise<Result<Posted, CallFailure>> {
  const opened = await carried(ports, context, 'checked-out', Opened);
  if (!opened.ok) return opened;
  const { pull } = opened.value;
  const { mount } = state.project;
  const forge = forgeOf(ports, mount);
  if (!forge.ok) return forge;
  if (forge.value.review === undefined)
    return err(
      stop(problem(errors, 'error_forge_review_unsupported', { mount, number: pull.number })),
    );
  const made = await planned(ports, context, { ...state, pull });
  if (!made.ok) return made;
  const { all, plan } = made.value;
  const opening = {
    exchanges: 0,
    turns: [],
    revised: [],
    asks: [...plan.ask],
    guarded: [...plan.guarded],
  };
  if (plan.fix.length > 0) {
    const tree = await ports.tree(state.slot, signal);
    if (!tree.ok) return tree;
    const review = { ...opening, findings: all, chosen: [...plan.fix] };
    return ok({ ...state, pull, diff: bounded(tree.value.text), review });
  }
  const open = new Set(all.map((finding) => finding.id));
  const said = { lines: foundText(all, plan, state), asking: plan.ask.length > 0 };
  const review = await sent(ports, context, { ...state, pull }, { all, open }, said, signal);
  if (!review.ok) return review;
  const { diff, ...discussion } = review.value;
  return ok({ ...state, pull, diff, review: { ...opening, ...discussion } });
}

/**
 * Posts the review after the fix ran, once per run, as its summary: every finding marked fixed in the commit Edgar pushed, with nothing left to change on newer commits the run caught up with, or open, notes only on the open ones, asking for changes only while an open one is a blocker, why nothing was pushed when it was not, which commits it did not read, the checks that did not pass, and where to answer when the review still asks about open findings, or that it is done.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The posted state, its review not posted yet.
 * @param signal Stops the reads and the post.
 * @returns The state with the posted review, or the failure.
 */
export async function summarized(
  ports: CardPorts,
  context: StepContext,
  state: Posted,
  signal: AbortSignal,
): Promise<Result<Posted, CallFailure>> {
  const { review } = state;
  const { reviewed, stopped } = review;
  const fixed = new Map(
    (review.done ?? []).flatMap(({ id, commit }): [string, string][] => {
      if (commit !== undefined) return [[id, `Fixed in ${commit.slice(0, 7)}.`]];
      return reviewed === undefined ? [] : [[id, 'Nothing left to change on the newer commits.']];
    }),
  );
  const all = review.findings;
  const marks = new Map(
    all.map((finding): [string, string] => [finding.id, fixed.get(finding.id) ?? 'Open.']),
  );
  const open = new Set(all.filter((finding) => !fixed.has(finding.id)).map((each) => each.id));
  const asking = stopped === undefined && askIds(review).length > 0;
  const changed = new Set([...changedOf(state)].map(segments));
  const outside = all
    .filter((finding) => !changed.has(segments(finding.path)))
    .map((each) => each.id);
  const lines = [
    ...(stopped === undefined ? [] : [stopped]),
    ...foundText(all, { outside, guarded: review.guarded ?? [] }, state),
    ...unreadText(state),
  ];
  const said = { marks, lines, asking, ...(reviewed === undefined ? {} : { reviewed }) };
  const posted = await sent(ports, context, state, { all, open }, said, signal);
  if (!posted.ok) return posted;
  const { diff: _diff, ...discussion } = posted.value;
  return ok({ ...state, review: { ...review, ...discussion } });
}
