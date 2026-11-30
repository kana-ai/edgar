import {
  problem,
  type Fetcher,
  type MappingRow,
  type Problem,
  type Progress,
  type ProviderError,
  type Result,
  type Retry,
  type Secret,
} from '@edgar/core';
import { appCredential, fixedCredential, type GithubCredential } from '@edgar/extension-github';
import { z } from 'zod';
import { errors } from '../error';
import { type Call, type Failed, type Vendor } from './mapping';
import { transport, type Answer } from './rest';

/** Reads GitHub's REST API, to tell where a pull request Vanta fails on was merged. */
export interface GithubReader {
  readonly get: (
    call: Call,
    path: string,
    query: URLSearchParams,
    signal: AbortSignal,
  ) => Promise<Result<Answer, ProviderError>>;
}

/** What a GitHub reader is built from: the guarded fetcher, the credential it signs in with and the clock. */
export interface GithubContext {
  readonly fetch: Fetcher;
  readonly credential: GithubCredential;
  readonly now: () => number;
}

/** The GitHub sign-in variables of a vanta mount, as parsed: a token, or the GitHub App's three. */
export interface GithubSignIn {
  readonly GITHUB_TOKEN?: Secret | undefined;
  readonly GITHUB_APP_ID?: string | undefined;
  readonly GITHUB_APP_INSTALLATION_ID?: string | undefined;
  readonly GITHUB_APP_PRIVATE_KEY?: Secret | undefined;
}

/**
 * Builds the credential a vanta mount's GitHub variables name: the GitHub App, through the github extension's own installation tokens, when its three are set, otherwise the token.
 * @param variables The parsed variables, which never set both.
 * @param fetch The guarded fetcher the installation token is asked for through.
 * @returns The credential, or undefined when the mount signs in to GitHub no way.
 */
export function githubCredential(
  variables: GithubSignIn,
  fetch: Fetcher,
): GithubCredential | undefined {
  const appId = variables.GITHUB_APP_ID;
  const installationId = variables.GITHUB_APP_INSTALLATION_ID;
  const privateKey = variables.GITHUB_APP_PRIVATE_KEY;
  if (appId !== undefined && installationId !== undefined && privateKey !== undefined)
    return appCredential({ appId, installationId, privateKey }, fetch, Date.now);
  return variables.GITHUB_TOKEN === undefined ? undefined : fixedCredential(variables.GITHUB_TOKEN);
}

type GithubCode =
  | 'error_vanta_github_unauthenticated'
  | 'error_vanta_github_denied'
  | 'error_vanta_github_not_found'
  | 'error_vanta_github_invalid'
  | 'error_vanta_github_rate_limited'
  | 'error_vanta_github_unavailable';

const statusRows: ReadonlyMap<string, MappingRow<GithubCode>> = new Map(
  Object.entries({
    '401': { code: 'error_vanta_github_unauthenticated', retry: 'permanent', progress: 'refused' },
    '403': { code: 'error_vanta_github_denied', retry: 'permanent', progress: 'refused' },
    '404': { code: 'error_vanta_github_not_found', retry: 'permanent', progress: 'refused' },
    '422': { code: 'error_vanta_github_invalid', retry: 'permanent', progress: 'refused' },
    '429': { code: 'error_vanta_github_rate_limited', retry: 'temporary', progress: 'refused' },
    '500': { code: 'error_vanta_github_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '502': { code: 'error_vanta_github_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '503': { code: 'error_vanta_github_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '504': {
      code: 'error_vanta_github_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
  } satisfies Record<string, MappingRow<GithubCode>>),
);

/**
 * Builds a GitHub provider error from a problem and the facts of the call.
 * @param found The problem a person reads.
 * @param call The call that failed.
 * @param facts The retry state, how far the request got, the status GitHub answered if any, and the original.
 * @returns The provider error.
 */
function provider(
  found: Problem,
  call: Call,
  facts: {
    readonly retry: Retry;
    readonly progress: Progress;
    readonly cause: unknown;
    readonly vendorCode?: string;
  },
): ProviderError {
  return {
    vendorCode: undefined,
    ...found,
    ...facts,
    provider: 'github',
    operation: call.operation,
    target: call.target,
  };
}

/** A refusal whose cause holds GitHub's words. */
const Said = z.object({ error: z.object({ message: z.string() }) });

/**
 * Tells GitHub's secondary rate limit, which may come with no reset, by its words; GitHub gives it no code of its own, as the github extension's captured answer shows.
 * @param cause The refusal's cause.
 * @returns True for a secondary rate limit.
 */
function secondary(cause: unknown): boolean {
  const said = Said.safeParse(cause);
  return said.success && said.data.error.message.toLowerCase().includes('secondary rate limit');
}

/**
 * Classifies a failed GitHub answer by its status; a 403 that spent the rate limit or hit the secondary one is a rate limit, and anything unlisted is unexpected and permanent.
 * @param call The call that failed.
 * @param failed The status, the reset and the cause.
 * @returns The provider error.
 */
function githubFailure(call: Call, failed: Failed): ProviderError {
  const { status, cause } = failed;
  const limited = status === 403 && (failed.reset !== undefined || secondary(cause));
  const row = statusRows.get(limited ? '429' : String(status));
  const vendorCode = String(status);
  if (row === undefined) {
    const found = problem(errors, 'error_vanta_github_unexpected', {
      operation: call.operation,
      status,
    });
    return provider(found, call, { retry: 'permanent', progress: 'bad_answer', cause, vendorCode });
  }
  const found = problem(errors, row.code, { operation: call.operation });
  return provider(found, call, { retry: row.retry, progress: row.progress, cause, vendorCode });
}

/** How GitHub's failures are built. */
export const githubVendor: Vendor = {
  failure: githubFailure,
  held: (call) =>
    provider(
      problem(errors, 'error_vanta_github_rate_limited', { operation: call.operation }),
      call,
      {
        retry: 'temporary',
        progress: 'not_sent',
        cause: undefined,
      },
    ),
  unanswered: (call, cause) =>
    provider(
      problem(errors, 'error_vanta_github_unavailable', { operation: call.operation }),
      call,
      {
        retry: 'temporary',
        progress: 'sent_without_answer',
        cause,
      },
    ),
  badAnswer: (call, cause) =>
    provider(
      problem(errors, 'error_vanta_github_bad_answer', { operation: call.operation }),
      call,
      {
        retry: 'permanent',
        progress: 'bad_answer',
        cause,
      },
    ),
};

/**
 * Builds the GitHub reader of one mount: one transport that holds calls while a rate limit lasts, and the credential's current token in each call's header only; a token the credential cannot give is returned as its failure, and nothing is read.
 * @param context The fetcher, the credential and the clock.
 * @returns The reader.
 */
export function githubReader(context: GithubContext): GithubReader {
  const http = transport(context.fetch, context.now, githubVendor);
  return {
    get: async (call, path, query, signal) => {
      const token = await context.credential.current();
      if (!token.ok) return token;
      return http.send(
        {
          ...call,
          url: `https://api.github.com${path}?${query.toString()}`,
          method: 'GET',
          headers: {
            accept: 'application/vnd.github+json',
            authorization: `Bearer ${token.value.reveal()}`,
            'x-github-api-version': '2022-11-28',
            'user-agent': 'edgar-vanta',
          },
        },
        signal,
      );
    },
  };
}
