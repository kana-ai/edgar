import type { QueuedNotice } from '@edgar/engine';

/** What a pull request is on the forge: a draft, or ready for review. */
type Mark = 'draft' | 'ready';

/** What the first announcement of a pull request says: the card's comment that it is open, and the ready notice for the channel and the person who asked. */
export interface FirstWords {
  readonly opened: string;
  readonly notice: Extract<QueuedNotice, { readonly kind: 'pulls_ready' }>;
}

/** Proof that a pull request may be announced: the card's move to review, its opened comment and the ready notice each take one, and only `decided`, `resting`, `following` and `reviewed` make one, so a path that skips the decision does not compile. */
export class Announcement {
  readonly #words: FirstWords | undefined;

  /**
   * Keeps what the first announcement says, none when it was announced before.
   * @param words The first announcement's words, or undefined.
   */
  private constructor(words: FirstWords | undefined) {
    this.#words = words;
  }

  /**
   * The one decision every path takes before it tells anyone of a pull request: none for a draft, the first announcement's words the first time it is ready for review, and no words when it was announced before, which only lets its card rest in review again.
   * @param first Whether nobody was told of the pull request yet.
   * @param now What the pull request is now.
   * @param words Builds the first announcement's words, called only the first time.
   * @returns The announcement, or undefined for a draft.
   */
  static decided(first: boolean, now: Mark, words: () => FirstWords): Announcement | undefined {
    if (now !== 'ready') return undefined;
    return new Announcement(first ? words() : undefined);
  }

  /**
   * Lets a card rest in review while its run waits on its pull request, only once the pull request was announced; nothing asks for a review of a draft.
   * @param announced Whether the pull request was announced.
   * @returns The announcement, with no words, or undefined.
   */
  static resting(announced: boolean): Announcement | undefined {
    return announced ? new Announcement(undefined) : undefined;
  }

  /**
   * Lets a card rest in review while the open pull request that already makes its change, which the run follows, is open; nothing is announced, since the pull request is not the run's own.
   * @returns The announcement, with no words.
   */
  static following(): Announcement {
    return new Announcement(undefined);
  }

  /**
   * Lets the card of a person's pull request rest in review once Edgar's review of it is done, as the pull request then waits on its people, only for a review that did not stop; nothing is announced.
   * @param review The review, whose stop, if any, says why it ended early.
   * @param review.stopped Why the review stopped, if it did.
   * @returns The announcement, with no words, or undefined for a review that stopped.
   */
  static reviewed(review: { readonly stopped?: string | undefined }): Announcement | undefined {
    return review.stopped === undefined ? new Announcement(undefined) : undefined;
  }

  /**
   * What the first announcement says, undefined when it was announced before.
   * @returns The words, or undefined.
   */
  get words(): FirstWords | undefined {
    return this.#words;
  }
}
