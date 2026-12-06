import { protectedPaths } from '@edgar/core';
import type { LocalContext } from '@edgar/engine';
import type { z } from 'zod';
import { pullTitle } from './body';
import { comment, moved } from './tracker';
import { openedText, pullLink, pullsReady, ranOf } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import type { Drafted } from '../shared/state';

type DraftedState = z.infer<typeof Drafted>;

/** What a pull request is on the forge: a draft, or ready for review. */
type Mark = 'draft' | 'ready';

/**
 * The one decision every path takes before it tells anyone of a pull request: announce it only once it is ready for review, and only the first time. A draft is never announced, and one announced before is never announced again, whatever it is now.
 * @param state Whether nobody was told of the pull request yet.
 * @param now What the pull request is now.
 * @returns True when the announcement goes out now.
 */
export function announcing(state: { readonly unannounced?: true }, now: Mark): boolean {
  return now === 'ready' && state.unannounced === true;
}

/**
 * The stage a card rests in while its run waits on its pull request: review once the pull request was announced, working before, since nothing asks for a review of a draft.
 * @param state Whether nobody was told of the pull request yet.
 * @returns The stage.
 */
export function restingStage(state: { readonly unannounced?: true }): 'review' | 'working' {
  return state.unannounced === true ? 'working' : 'review';
}

/**
 * Tells everyone of a pull request once it is ready for review, and never while it is a draft: the card's comment that it is open and needs a review and a merge, the card's move to review, and the ready notice for the channel and the person who asked. Each happens once a run; a pull request announced before only has its card moved to review again, where a CI repair or an answer may have moved it from.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param state The drafted state.
 * @param now What the pull request is now.
 * @returns The state, rid of `unannounced` once announced.
 */
export async function announce(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
  now: Mark,
): Promise<DraftedState> {
  if (now !== 'ready') return state;
  const first = announcing(state, now);
  if (first) await comment(ports, context, state, 'opened', openedOf(state));
  await moved(ports, context, state, 'review');
  if (!first) return state;
  const pull = {
    repository: state.project.repository,
    number: state.pull.number,
    url: state.pull.url,
    title: pullTitle(state.plan),
  };
  const ready = pullsReady(state.input, state.plan, pull, touchedNotices(state), false);
  await ports.notify(context, ready, 'pulls_ready');
  const { unannounced: _unannounced, ...announced } = state;
  return announced;
}

/**
 * The card's comment that the pull request is open, in words that fit what checked it, what CI said and how many images of the change it shows.
 * @param state The drafted state.
 * @returns The comment.
 */
function openedOf(state: DraftedState): string {
  const link = pullLink(state.project.repository, state.pull);
  const behalf = state.input.item.requestedBy?.name;
  const images = (state.evidence ?? []).reduce(
    (count, entry) => count + ('images' in entry ? Object.keys(entry.images ?? {}).length : 0),
    0,
  );
  return openedText(link, ranOf(state), ciOf(state), behalf, images);
}

/**
 * What CI said of the head, as the announcement words it: passed when every check passed with none excused or missing, none for a repository with no CI, and otherwise shown on the pull request.
 * @param state The drafted state.
 * @returns Passed, shown or none.
 */
function ciOf(state: DraftedState): 'passed' | 'shown' | 'none' {
  const { ready, stopped } = state.ci;
  const noCi =
    state.project.ci === 'none' ||
    ready?.basis === 'edgar_verify' ||
    stopped?.reason === 'unverified';
  if (noCi) return 'none';
  const clean =
    ready !== null &&
    stopped === null &&
    ready.flaky.length === 0 &&
    ready.baseFailing.length === 0 &&
    (ready.unreported ?? []).length === 0;
  return clean ? 'passed' : 'shown';
}

/**
 * The project's notices whose paths the change touched in any review round.
 * @param state The drafted state.
 * @returns Each notice's text, in the project's order.
 */
function touchedNotices(state: DraftedState): readonly string[] {
  const changed = [...new Set(state.rounds.flatMap((round) => round.changedPaths))];
  return state.project.notices
    .filter((notice) => protectedPaths(state.slot.path, notice.paths, changed).length > 0)
    .map((notice) => notice.text);
}
