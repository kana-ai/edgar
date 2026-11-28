import { err, ok, type Fetcher, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { badAnswer } from '../client/mapping';
import { issueAddress, rest } from '../client/rest';
import { credentialOf, type GithubVariables } from '../client/token';

/** What reading a pull request needs: the token and the host's fetcher. */
export interface GithubPullContext {
  readonly environment: GithubVariables;
  readonly fetch: Fetcher;
}

const Pull = z.object({
  state: z.enum(['open', 'closed']),
  merged_at: z.iso.datetime().nullable(),
});

/**
 * Reads whether a pull request is open, closed or merged.
 * @param context The token and the fetcher.
 * @param target The pull request as `owner/name#number`.
 * @param signal Cancels the call.
 * @returns The state, or the classified failure.
 */
export async function pullRequestState(
  context: GithubPullContext,
  target: string,
  signal: AbortSignal,
): Promise<Result<'open' | 'closed' | 'merged', ProviderError>> {
  const operation = 'pulls.get';
  const address = issueAddress(target, operation);
  if (!address.ok) return address;
  const path = `/repos/${address.value.repo}/pulls/${address.value.number}`;
  const token = credentialOf(context);
  const answer = await rest(
    { fetch: context.fetch, token, method: 'GET', path, operation, target },
    signal,
  );
  if (!answer.ok) return answer;
  const pull = Pull.safeParse(answer.value.body);
  if (!pull.success) return err(badAnswer({ operation, target, read: true }, pull.error.issues));
  if (pull.data.merged_at !== null) return ok('merged');
  return ok(pull.data.state);
}
