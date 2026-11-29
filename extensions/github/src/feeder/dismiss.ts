import {
  err,
  ok,
  problem,
  type ProviderError,
  type Result,
  type Silence,
  type SilenceReason,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer, dismissOperation, notSent, type Call } from '../client/mapping';
import { rest } from '../client/rest';
import { credentialOf } from '../client/token';
import { errors } from '../error';
import type { GithubFeedContext } from './poll';

/** The most characters GitHub takes in an alert's dismissed comment; a longer one is refused and the alert stays open. */
const commentCharacters = 280;

/** GitHub's dismissal reason for each reason a person gives. */
const dismissedReason = {
  accepted: 'tolerable_risk',
  inaccurate: 'inaccurate',
  unused: 'not_used',
} as const satisfies Record<SilenceReason, string>;

/** The fields of one alert the dismissal reads. */
const Alert = z.object({ state: z.string().max(30), updated_at: z.iso.datetime() });

/** An alert's upstream id, as the alerts feeder writes it. */
const alertId = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/dependabot\/([1-9]\d{0,9})$/;

/**
 * Fits a person's words to the comment GitHub takes: on one line, and when too long cut at a sentence end that keeps most of them, or else with an ellipsis.
 * @param note The words.
 * @returns At most 280 characters.
 */
export function dismissedComment(note: string): string {
  const text = Array.from(note.replace(/\s+/g, ' ').trim());
  if (text.length <= commentCharacters) return text.join('');
  const cut = text.slice(0, commentCharacters - 1).join('');
  const end = cut.lastIndexOf('. ');
  return end > commentCharacters / 2 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`;
}

/**
 * Finds the alert an upstream id names, in a repository the mount reads.
 * @param context The mount's options.
 * @param silence The finding to close.
 * @returns The repository and the alert number, or undefined.
 */
function alertOf(
  context: GithubFeedContext,
  silence: Silence,
): { readonly repo: string; readonly number: string } | undefined {
  const [, repo, number] = alertId.exec(silence.upstreamId) ?? [];
  const mounted = context.options.repos ?? [];
  return repo === undefined || number === undefined || !mounted.includes(repo)
    ? undefined
    : { repo, number };
}

/**
 * Dismisses one Dependabot alert on a person's word: it reads the alert first, leaves one that is no longer open as it is, refuses one that changed after the person decided, such as one reopened since, and otherwise dismisses it with their reason and their words.
 * @param context The options, the token and the fetcher.
 * @param silence The alert, the words, the reason and when the person decided.
 * @param signal Cancels the calls.
 * @returns Nothing once the alert is closed, or the classified failure.
 */
export async function dismissAlert(
  context: GithubFeedContext,
  silence: Silence,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const target = alertOf(context, silence);
  const call: Call = { operation: dismissOperation, target: silence.upstreamId, read: true };
  if (target === undefined)
    return err(
      notSent(problem(errors, 'error_github_alert_unknown', { target: silence.upstreamId }), call),
    );
  const request = { ...call, fetch: context.fetch, token: credentialOf(context) };
  const path = `/repos/${target.repo}/dependabot/alerts/${target.number}`;
  const read = await rest({ ...request, method: 'GET', path }, signal);
  if (!read.ok) return read;
  const alert = Alert.safeParse(read.value.body);
  if (!alert.success) return err(badAnswer(call, alert.error.issues));
  if (alert.data.state !== 'open') return ok(undefined);
  if (Date.parse(alert.data.updated_at) > Date.parse(silence.decidedAt))
    return err(
      notSent(problem(errors, 'error_github_alert_changed', { alert: target.number }), call),
    );
  const body = {
    state: 'dismissed',
    dismissed_reason: dismissedReason[silence.reason],
    dismissed_comment: dismissedComment(silence.note),
  };
  const sent = await rest({ ...request, method: 'PATCH', path, body }, signal);
  return sent.ok ? ok(undefined) : sent;
}
