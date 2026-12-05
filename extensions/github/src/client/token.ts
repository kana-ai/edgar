import {
  err,
  fromThrowing,
  ok,
  problem,
  Secret,
  secret,
  type Fetcher,
  type Logger,
  type Problem,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { createPrivateKey, sign } from 'node:crypto';
import { z } from 'zod';
import { errors } from '../error';
import { appOperation, appTokenOperation, badAnswer, notSent, type Call } from './mapping';
import { quotaGate, quotaMeter, type QuotaWindows } from './quota';
import { keptAnswers, rest, type GithubCredential } from './rest';

/** The App sign-in variables; with GITHUB_TOKEN they are the two ways a mount signs in, and exactly one is set. */
const appVariables = [
  'GITHUB_APP_ID',
  'GITHUB_APP_INSTALLATION_ID',
  'GITHUB_APP_PRIVATE_KEY',
] as const;

/** A GitHub App or installation id: a positive whole number. */
const numericId = /^[1-9][0-9]{0,15}$/;

/** How long before its expiry an installation token is replaced. */
const renewMarginMilliseconds = 5 * 60_000;

/**
 * Tells whether a text is an RSA private key node:crypto can read.
 * @param text The PEM text.
 * @returns True for an RSA private key.
 */
function rsaKey(text: string): boolean {
  const read = fromThrowing(
    () => createPrivateKey(text),
    () => undefined,
  );
  return read.ok && read.value.asymmetricKeyType === 'rsa';
}

/** The App's private key: PEM text, where a literal \n stands for a line break as environment files often hold it. */
const privateKey = z
  .string()
  .max(16_384)
  .transform((text) => text.replaceAll('\\n', '\n'))
  .refine(rsaKey, 'use the RSA private key GitHub made for the App, as PEM text')
  .pipe(secret);

/**
 * Adds an issue for each sign-in variable that is wrong: a mix of the token and App variables marks the token, a partial App set marks each missing App variable, and nothing set marks the token as missing.
 * @param variables The parsed variables.
 * @param context Where the issues go.
 */
function signInIssues(
  variables: { readonly [Name in (typeof appVariables)[number] | 'GITHUB_TOKEN']?: unknown },
  context: z.RefinementCtx,
): void {
  const missing = appVariables.filter((name) => variables[name] === undefined);
  const token = variables.GITHUB_TOKEN !== undefined;
  if (token && missing.length < appVariables.length) {
    context.addIssue({
      code: 'custom',
      path: ['GITHUB_TOKEN'],
      message: 'set it or the three GITHUB_APP_ variables, not both',
    });
    return;
  }
  if (token) return;
  for (const name of missing.length === appVariables.length ? ['GITHUB_TOKEN'] : missing) {
    context.addIssue({
      code: 'custom',
      path: [name],
      message: 'set GITHUB_TOKEN, or all three GITHUB_APP_ variables',
    });
  }
}

/** The GitHub App's variables, each optional: its id, its installation id and its private key, which becomes a secret. */
export const githubAppVariables = z.object({
  GITHUB_APP_ID: z.string().regex(numericId, 'use the App id, a number').optional(),
  GITHUB_APP_INSTALLATION_ID: z
    .string()
    .regex(numericId, 'use the installation id, a number')
    .optional(),
  GITHUB_APP_PRIVATE_KEY: privateKey.optional(),
});

/** A github mount's variables: GITHUB_TOKEN, or the GitHub App's id, installation id and private key. */
export const githubVariables = z
  .object({
    GITHUB_TOKEN: z.string().max(500).pipe(secret).optional(),
    ...githubAppVariables.shape,
  })
  .superRefine(signInIssues);

/** A github mount's parsed variables. */
export type GithubVariables = z.output<typeof githubVariables>;

/** What a GitHub App signs in with. */
export interface GithubApp {
  readonly appId: string;
  readonly installationId: string;
  readonly privateKey: Secret;
  /** The narrower permissions its installation tokens carry, such as `{ contents: 'read' }` for a caller that only reads; every permission the installation grants when left out. */
  readonly permissions?: Readonly<Record<string, 'read' | 'write'>>;
}

/** An installation token and when it expires, in milliseconds since the epoch. */
interface Issued {
  readonly token: Secret;
  readonly expiresAt: number;
  readonly permissions: Readonly<Record<string, string>>;
}

const AppAnswer = z.object({ slug: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/) });

const IssuedAnswer = z.object({
  token: z.string().min(1).max(500),
  expires_at: z.iso.datetime(),
  permissions: z.record(z.string().max(100), z.string().max(20)).default({}),
});

/**
 * Wraps a fixed token, such as a personal access token, which is never renewed.
 * @param token The token.
 * @returns The credential.
 */
export function fixedCredential(token: Secret): GithubCredential {
  return { current: () => Promise.resolve(ok(token)) };
}

/**
 * Encodes a JSON value as base64url, for a JWT part.
 * @param value The value.
 * @returns The encoded text.
 */
function encoded(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/**
 * Signs the App's JWT with RS256: issued a minute ago against clock drift, expiring in nine minutes, under GitHub's ten.
 * @param app The App.
 * @param now The time, in milliseconds since the epoch.
 * @returns The JWT, or `error_github_app_key_invalid` when the key cannot sign.
 */
export function signedJwt(app: GithubApp, now: number): Result<Secret, Problem> {
  const seconds = Math.floor(now / 1000);
  const claims = { iat: seconds - 60, exp: seconds + 540, iss: Number(app.appId) };
  const unsigned = `${encoded({ alg: 'RS256', typ: 'JWT' })}.${encoded(claims)}`;
  const signature = fromThrowing(
    () => sign('sha256', Buffer.from(unsigned), app.privateKey.reveal()).toString('base64url'),
    () => problem(errors, 'error_github_app_key_invalid'),
  );
  return signature.ok ? ok(new Secret(`${unsigned}.${signature.value}`)) : signature;
}

/**
 * Sends one call signed as the App itself, with a fresh JWT; both such calls are safe to send twice, so a lost answer may be retried.
 * @param app The App.
 * @param fetch The fetcher.
 * @param request The method, the path, the body when it has one, and the call's facts.
 * @returns The answer's body, or the classified failure.
 */
async function asApp(
  app: GithubApp,
  fetch: Fetcher,
  request: {
    readonly method: 'GET' | 'POST';
    readonly path: string;
    readonly body?: unknown;
    readonly call: Call;
    readonly now: number;
  },
): Promise<Result<unknown, ProviderError>> {
  const { call } = request;
  const jwt = signedJwt(app, request.now);
  if (!jwt.ok) return err(notSent(jwt.error, call));
  const answer = await rest(
    {
      fetch,
      token: fixedCredential(jwt.value),
      method: request.method,
      path: request.path,
      ...(request.body === undefined ? {} : { body: request.body }),
      operation: call.operation,
      target: call.target,
      repeatable: true,
    },
    new AbortController().signal,
  );
  return answer.ok ? ok(answer.value.body) : answer;
}

/**
 * Trades the App's JWT for an installation token, narrowed to the permissions the App asks for when it names any.
 * @param app The App.
 * @param fetch The fetcher.
 * @param now The time, in milliseconds since the epoch.
 * @returns The token and its expiry, or the classified failure.
 */
async function installationToken(
  app: GithubApp,
  fetch: Fetcher,
  now: number,
): Promise<Result<Issued, ProviderError>> {
  const call: Call = { operation: appTokenOperation, target: app.installationId, read: true };
  const path = `/app/installations/${app.installationId}/access_tokens`;
  const body = app.permissions === undefined ? undefined : { permissions: app.permissions };
  const answer = await asApp(app, fetch, { method: 'POST', path, body, call, now });
  if (!answer.ok) return answer;
  const parsed = IssuedAnswer.safeParse(answer.value);
  if (!parsed.success) return err(badAnswer(call, parsed.error.issues));
  const expiresAt = Date.parse(parsed.data.expires_at);
  return ok({
    token: new Secret(parsed.data.token),
    expiresAt,
    permissions: parsed.data.permissions,
  });
}

/**
 * Reads the login of the App's bot account, the account its installation tokens act as.
 * @param app The App.
 * @param fetch The fetcher.
 * @param now The time, in milliseconds since the epoch.
 * @returns The login, such as `edgar[bot]`, or the classified failure.
 */
async function botLogin(
  app: GithubApp,
  fetch: Fetcher,
  now: number,
): Promise<Result<string, ProviderError>> {
  const call: Call = { operation: appOperation, target: app.appId, read: true };
  const answer = await asApp(app, fetch, { method: 'GET', path: '/app', call, now });
  if (!answer.ok) return answer;
  const parsed = AppAnswer.safeParse(answer.value);
  return parsed.success
    ? ok(`${parsed.data.slug}[bot]`)
    : err(badAnswer(call, parsed.error.issues));
}

/**
 * Builds a GitHub App credential: it fetches an installation token on first use, keeps it, replaces it when under five minutes are left, and runs one fetch at a time that every caller waiting shares. Each fetch uses the call timeout of its own, never a caller's signal, since the callers share it. The bot's login is read once and kept, and the installation's grants are kept with its token.
 * @param app The App.
 * @param fetch The fetcher.
 * @param now The clock, in milliseconds since the epoch.
 * @returns The credential.
 */
export function appCredential(app: GithubApp, fetch: Fetcher, now: () => number): GithubCredential {
  let cached: Issued | undefined;
  let pending: Promise<Result<Secret, ProviderError>> | undefined;
  let login: Promise<Result<string, ProviderError>> | undefined;
  const refresh = (): Promise<Result<Secret, ProviderError>> => {
    pending ??= installationToken(app, fetch, now()).then((issued) => {
      pending = undefined;
      if (!issued.ok) return issued;
      cached = issued.value;
      return ok(issued.value.token);
    });
    return pending;
  };
  return {
    current: () =>
      cached !== undefined && cached.expiresAt - now() > renewMarginMilliseconds
        ? Promise.resolve(ok(cached.token))
        : refresh(),
    renew: (refused) => {
      if (cached !== undefined && cached.token !== refused)
        return Promise.resolve(ok(cached.token));
      cached = undefined;
      return refresh();
    },
    login: () => {
      login ??= botLogin(app, fetch, now()).then((found) => {
        if (!found.ok) login = undefined;
        return found;
      });
      return login;
    },
    grants: async () => {
      const token = cached === undefined ? await refresh() : ok(cached.token);
      if (!token.ok) return token;
      return ok(cached?.permissions ?? {});
    },
  };
}

/**
 * Finds the path that names the credential's own account: `/user` for a token, the bot user for an App, since GitHub refuses `/user` to an installation token.
 * @param credential The credential.
 * @returns The path, or why the bot's login cannot be read.
 */
export async function accountPath(
  credential: GithubCredential,
): Promise<Result<string, ProviderError>> {
  if (credential.login === undefined) return ok('/user');
  const login = await credential.login();
  return login.ok ? ok(`/users/${encodeURIComponent(login.value)}`) : login;
}

/**
 * Builds the credential a mount's variables name: the App when its three variables are set, otherwise the token.
 * @param variables The parsed variables.
 * @param fetch The fetcher.
 * @param now The clock, in milliseconds since the epoch.
 * @returns The credential.
 */
function credentialFrom(
  variables: GithubVariables,
  fetch: Fetcher,
  now: () => number,
): GithubCredential {
  const appId = variables.GITHUB_APP_ID;
  const installationId = variables.GITHUB_APP_INSTALLATION_ID;
  const key = variables.GITHUB_APP_PRIVATE_KEY;
  if (appId !== undefined && installationId !== undefined && key !== undefined)
    return appCredential({ appId, installationId, privateKey: key }, fetch, now);
  if (variables.GITHUB_TOKEN === undefined)
    throw new Error('github: no sign-in variables, which the variables schema never lets through');
  return fixedCredential(variables.GITHUB_TOKEN);
}

/** One credential per parsed variables object, so every call of a capability shares one installation token. */
const credentials = new WeakMap<GithubVariables, GithubCredential>();

/** Each installation's rate-limit windows, or each token mount's, shared by the feeders, trackers and forges of its mounts, whose variables are parsed apart. */
const windows = new Map<string, QuotaWindows>();

/**
 * Finds the windows of a capability's quota: its App installation's, which every mount of the installation shares, or its mount's for a token.
 * @param variables The parsed variables.
 * @param mount The mount.
 * @returns The windows.
 */
function windowsOf(variables: GithubVariables, mount: string): QuotaWindows {
  const installation = variables.GITHUB_APP_INSTALLATION_ID;
  const key = installation === undefined ? `mount:${mount}` : `installation:${installation}`;
  const known = windows.get(key) ?? new Map();
  windows.set(key, known);
  return known;
}

/**
 * Finds the credential of a capability's context, building it on first use, with its quota's meter and gate, and the answers it keeps for conditional reads, when the context has a log.
 * @param context The capability's variables, fetcher, mount and log.
 * @returns The credential.
 */
export function credentialOf(context: {
  readonly environment: GithubVariables;
  readonly fetch: Fetcher;
  readonly mountId?: string;
  readonly log?: Logger;
}): GithubCredential {
  const known = credentials.get(context.environment);
  if (known !== undefined) return known;
  const built = credentialFrom(context.environment, context.fetch, Date.now);
  const mount = context.mountId ?? 'github';
  const shared = windowsOf(context.environment, mount);
  const made =
    context.log === undefined
      ? built
      : {
          ...built,
          meter: quotaMeter(context.log, mount, shared),
          held: quotaGate(shared),
          answers: keptAnswers(),
        };
  credentials.set(context.environment, made);
  return made;
}
