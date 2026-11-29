import type { Outcome, Refusal } from '@edgar/contracts';
import type { Remote } from '@edgar/ui/screens';
import type { ConfirmationOutcome } from '@edgar/ui/surfaces';

/** An answer or approval card's outcome: ok with nothing in it, or the sentence to show. */
export type CardOutcome =
  | { readonly ok: true; readonly value: null }
  | { readonly ok: false; readonly error: string };

/**
 * The server's sentence for a refusal: its message, then its fix when it gives one.
 * @param refusal The refusal.
 * @returns The sentence to show.
 */
export function sentenceOf(refusal: Refusal): string {
  return refusal.fix === undefined ? refusal.message : `${refusal.message} ${refusal.fix}`;
}

/**
 * Turns an answer into what a confirmation dialog shows.
 * @param outcome The answer.
 * @returns Confirmed, or the server's sentence.
 */
export function confirmationOf(outcome: Outcome<unknown>): ConfirmationOutcome {
  return outcome.ok ? { ok: true } : { ok: false, message: sentenceOf(outcome.error) };
}

/**
 * Turns an answer into what an answer or approval card shows.
 * @param outcome The answer.
 * @returns Ok with nothing in it, or the server's sentence.
 */
export function resultOf(outcome: Outcome<unknown>): CardOutcome {
  return outcome.ok ? { ok: true, value: null } : { ok: false, error: sentenceOf(outcome.error) };
}

/**
 * Keeps an answer's value and drops a refusal, for a part of a page that can be left out.
 * @param outcome The answer.
 * @returns The value, or undefined when it was refused.
 */
export function valueOf<T>(outcome: Outcome<T>): T | undefined {
  return outcome.ok ? outcome.value : undefined;
}

/**
 * Turns an answer into what a screen waits for; any refusal reads as edgard not answering.
 * @param outcome The answer.
 * @returns The loaded screen data, or unavailable.
 */
export function remoteOf<T>(outcome: Outcome<T>): Remote<T, 'unavailable'> {
  return {
    state: 'loaded',
    result: outcome.ok ? { ok: true, value: outcome.value } : { ok: false, error: 'unavailable' },
  };
}

/** How a refused page reads: the person may not see it, it does not exist, or it did not load. */
export type RefusalState = 'denied' | 'missing' | 'failed';

/**
 * Tells a refusal that denies the person the page from one that finds nothing and one that means edgard is not answering.
 * @param refusal The refusal.
 * @returns Denied for not signed in or not permitted, missing for not found or an address that names nothing, failed for the rest.
 */
export function refusalStateOf(refusal: Refusal): RefusalState {
  if (refusal.code === 'not_authenticated' || refusal.code === 'not_permitted') return 'denied';
  if (refusal.code === 'not_found' || refusal.code === 'invalid_input') return 'missing';
  return 'failed';
}
