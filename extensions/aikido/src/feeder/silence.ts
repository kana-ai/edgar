import { err, ok, problem, type ProviderError, type Result, type Silence } from '@edgar/core';
import { z } from 'zod';
import { badAnswer, notSent, type Call } from '../client/mapping';
import { errors } from '../error';
import { Issue, placedOf } from './item';
import type { AikidoFeedContext } from './poll';

/** The most pages of a group's open issues one answer reads before it ignores any. */
export const ignorePages = 4;

const issuePageSize = 500;

const apiPath = '/api/public/v1/issues';

const Listed = z.array(Issue).max(issuePageSize);

/** An item id the feeder writes: a group, or a group and a project. */
const itemId = /^([1-9]\d{0,9})(?::(.+))?$/;

/**
 * Reads every open issue of one group, so none is written before all are known.
 * @param context The session.
 * @param group The issue group id.
 * @param signal Cancels the calls.
 * @returns The open issues, or the classified failure.
 */
async function openIssues(
  context: AikidoFeedContext,
  group: string,
  signal: AbortSignal,
): Promise<Result<readonly Issue[], ProviderError>> {
  const call: Call = { operation: 'issues.export', target: group };
  const issues: Issue[] = [];
  for (let page = 0; page < ignorePages; page += 1) {
    const query = new URLSearchParams({
      format: 'json',
      filter_status: 'open',
      filter_issue_group_id: group,
      per_page: String(issuePageSize),
      page: String(page),
    });
    const answer = await context.session.get(call, `${apiPath}/export`, query, signal);
    if (!answer.ok) return answer;
    const listed = Listed.safeParse(answer.value.json);
    if (!listed.success) return err(badAnswer(call, listed.error.issues));
    issues.push(...listed.data);
    if (listed.data.length < issuePageSize) return ok(issues);
  }
  const limit = ignorePages * issuePageSize;
  return err(notSent(problem(errors, 'error_aikido_group_too_large', { group, limit }), call));
}

/**
 * Tells whether Aikido first found an issue after the person decided.
 * @param issue The issue.
 * @param silence When the person decided.
 * @returns True when it came later, so it was not part of the decision.
 */
function foundAfter(issue: Issue, silence: Silence): boolean {
  return issue.first_detected_at * 1000 > Date.parse(silence.decidedAt);
}

/**
 * Ignores in Aikido, on a person's word, what a work item names, with their words as the reason: a group's item ignores the group, unless an issue was first found after they decided; a project's item, <group>:<project>, ignores one by one only the issues whose places name that project, found before they decided, and leaves the group's other issues open.
 * @param context The session and how places route.
 * @param silence The item, the words and when the person decided.
 * @param signal Cancels the calls.
 * @returns Nothing once the issues are ignored, or the first classified failure.
 */
export async function ignoreFinding(
  context: AikidoFeedContext,
  silence: Silence,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const call: Call = { operation: 'issues.ignore', target: silence.upstreamId };
  const [, group, project] = itemId.exec(silence.upstreamId) ?? [];
  if (group === undefined)
    return err(
      notSent(problem(errors, 'error_aikido_item_unknown', { target: silence.upstreamId }), call),
    );
  const issues = await openIssues(context, group, signal);
  if (!issues.ok) return issues;
  const body = { reason: silence.note };
  if (project === undefined) {
    if (issues.value.length === 0) return ok(undefined);
    if (issues.value.some((issue) => foundAfter(issue, silence)))
      return err(notSent(problem(errors, 'error_aikido_group_changed', { group }), call));
    const sent = await context.session.put(call, `${apiPath}/groups/${group}/ignore`, body, signal);
    return sent.ok ? ok(undefined) : sent;
  }
  const places = context.placement?.places ?? {};
  const own = issues.value.filter(
    (issue) =>
      !foundAfter(issue, silence) &&
      placedOf(issue, places).places.some((at) => at.project === project),
  );
  for (const issue of own) {
    const sent = await context.session.put(call, `${apiPath}/${issue.id}/ignore`, body, signal);
    if (!sent.ok) return sent;
  }
  return ok(undefined);
}
