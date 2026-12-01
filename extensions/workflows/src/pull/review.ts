import {
  err,
  ok,
  operationId,
  problem,
  type CallFailure,
  type ReviewNote,
  type ReviewRequest,
  type Result,
} from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import { bounded } from '../card/checks';
import { forgeOf } from '../card/push';
import { carried } from '../shared/reply';
import { code, plain } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { stop, type Finding, type Reviewed } from '../shared/state';
import { Opened, type Posted } from './state';

/** The lines of one hunk on the new side of a diff, first to last. */
interface Span {
  readonly start: number;
  readonly end: number;
}

/** A hunk's header, with its new side's first line and line count. */
const hunkHeader = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/**
 * Reads the new side of each hunk of a diff as git prints it, by the path the change leaves; a path git quotes, and a deleted file, have none, so no finding on them becomes a note.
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
      const named = line.slice(4).replace(/\t$/, '');
      path = named.startsWith('b/') ? named.slice(2) : undefined;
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

/**
 * The review's own text: its heading, every finding with where it is, whether or not it is also a note, the checks that did not pass, and where to answer; a review that could not read the change says why.
 * @param state The reviewed state.
 * @param head The pull request's head commit.
 * @param findings The posted findings, with whether each went on its lines.
 * @returns The text.
 */
function reviewBody(
  state: z.infer<typeof Reviewed>,
  head: string,
  findings: readonly { readonly finding: z.infer<typeof Finding>; readonly note: boolean }[],
): string {
  const unread = state.rounds.at(-1)?.unreviewed ?? null;
  if (unread !== null)
    return [`I could not review ${head.slice(0, 7)}: ${plain(unread)}`, ...failingLine(state)].join(
      '\n\n',
    );
  const all = findings.map((entry) => entry.finding);
  const listed = all.map(
    (finding) => `- ${findingLabel(finding)} ${placeOf(finding)} ${plain(finding.summary)}`,
  );
  return [
    headingOf(head, all),
    ...(listed.length === 0 ? [] : [listed.join('\n')]),
    ...failingLine(state),
    ...(all.length === 0
      ? []
      : ['Tell me in a reply to my question below which of these I should apply.']),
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
 * Builds the request of the review: every finding in its text, and a note for each that lies on lines of the change, asking for changes when one is a blocker.
 * @param state The reviewed state.
 * @param head The pull request's head commit.
 * @param findings The findings, numbered, with whether each goes on its lines.
 * @returns The review, without its repository, pull request and operation.
 */
function requestOf(
  state: z.infer<typeof Reviewed>,
  head: string,
  findings: readonly { readonly finding: z.infer<typeof Finding>; readonly note: boolean }[],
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
  const blocker = findings.some((entry) => entry.finding.severity === 'blocker');
  return {
    commit: head,
    verdict: blocker ? 'changes' : 'comment',
    body: reviewBody(state, head, findings),
    notes,
  };
}

/**
 * Reads the hunks of the change and the paths whose checkout differs from the pull request's head, both from the checkout's whole diff, never the reviewer's cut one, so a note only goes on lines the forge shows.
 * @param ports The ports.
 * @param state The reviewed state.
 * @param head The pull request's head commit.
 * @param signal Stops the reads.
 * @returns The diff, its hunks and the moved paths, or the failure.
 */
async function linesOf(
  ports: CardPorts,
  state: z.infer<typeof Reviewed>,
  head: string,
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
  const atHead = await ports.tree({ path: state.slot.path, base: head }, signal);
  if (!atHead.ok) return atHead;
  const { text } = tree.value;
  return ok({ text, hunks: hunksOf(text), moved: new Set(atHead.value.changed) });
}

/**
 * Posts the review on the pull request's head, once per run: the last round's upheld findings, numbered F1, F2 and on, all in its text and each also on its lines when the forge shows them; a review with no finding only comments. It never approves. Only a finding sent as a note is paired with a placed note, by path, first and last line, in order.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @param signal Stops the reads and the post.
 * @returns The state with the posted review, or the failure.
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
  const { mount, repository } = state.project;
  const forge = forgeOf(ports, mount);
  if (!forge.ok) return forge;
  if (forge.value.review === undefined)
    return err(
      stop(problem(errors, 'error_forge_review_unsupported', { mount, number: pull.number })),
    );
  const read = await linesOf(ports, state, pull.head, signal);
  if (!read.ok) return read;
  const upheld = state.rounds.at(-1)?.upheld ?? [];
  const numbered = upheld.map((finding, index) => ({ ...finding, id: `F${index + 1}` }));
  const findings = numbered.map((finding) => ({
    finding,
    note: onLines(finding, read.value.hunks, read.value.moved),
  }));
  const request = requestOf(state, pull.head, findings);
  const operation = operationId(`${context.runId}:review`, 0);
  const review = await forge.value.review(
    { ...request, repository, pull: pull.number, operationId: operation },
    signal,
  );
  if (!review.ok) return review;
  const placed = [...review.value.notes];
  const kept = findings.map(({ finding, note }) => {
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
  const discussion = { id, url, findings: kept, exchanges: 0, turns: [], revised: [] };
  return ok({ ...state, pull, diff: bounded(read.value.text), review: discussion });
}
