import type { Scope } from '@edgar/access';
import type { OutputOf } from '@edgar/contracts';
import { err, ok, problem, type MemberId, type Problem, type Result } from '@edgar/core';
import type { Database } from '@edgar/database';
import type { KeyObject } from 'node:crypto';
import {
  checkCredential,
  listCredentials,
  markCredential,
  ownCredential,
  renewStoredLogin,
  retireCredential,
  errors as runtimeErrors,
  sealingKey,
  storeCredential,
  type Checked,
  type CredentialView,
  type Mark,
  type ModelProvider,
  type ProviderId,
  type ProviderCredential,
} from '@edgar/runtime';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';

/** What the credential handlers need: the database, EDGAR_SECRET_KEY as set, the upstream the model proxy sends through, and the model providers of the mounted runtimes. */
export interface CredentialsDependencies {
  readonly database: Database;
  readonly secretKey: string | undefined;
  readonly upstream: (url: string, init: RequestInit) => Promise<Response>;
  readonly providers: readonly Pick<
    ModelProvider,
    'id' | 'name' | 'labels' | 'probe' | 'limits' | 'logins'
  >[];
}

/**
 * Checks a credential through the mounted provider of its id, which knows the smallest call that proves it.
 * @param dependencies The mounted providers and the upstream.
 * @param provider The credential's provider.
 * @param credential The credential.
 * @returns What the check found, or `error_provider_not_mounted` when no mounted runtime calls that provider.
 */
export async function checkWith(
  dependencies: Pick<CredentialsDependencies, 'providers' | 'upstream'>,
  provider: ProviderId,
  credential: ProviderCredential,
): Promise<Result<Checked, Problem>> {
  const mounted = dependencies.providers.find((entry) => entry.id === provider);
  if (mounted === undefined)
    return err(problem(errors, 'error_provider_not_mounted', { provider }));
  return checkCredential(dependencies.upstream, mounted, credential, Date.now());
}

/**
 * Shapes a stored credential for the API, never with its value: an API key shows only its hint.
 * @param view The credential.
 * @returns The route's credential.
 */
function shown(view: CredentialView): OutputOf<'credentialsAdd'> {
  return {
    credentialId: view.id,
    owner: view.owner,
    provider: view.provider,
    kind: view.kind,
    hint: view.hint,
    state: view.state,
    limitedUntil: view.limitedUntil?.toISOString() ?? null,
    lastCheckedAt: view.lastCheckedAt?.toISOString() ?? null,
    createdAt: view.createdAt.toISOString(),
  };
}

/**
 * Reads the member a scope speaks for; the local socket speaks for nobody.
 * @param scope Who asks.
 * @returns The member, or `error_credential_member_only`.
 */
function memberOf(scope: Scope): Result<MemberId, Problem> {
  return scope.principal.kind === 'member'
    ? ok(scope.principal.member)
    : err(problem(runtimeErrors, 'error_credential_member_only'));
}

/**
 * Builds the handler that lists the caller's own credentials without their values, for every role, an admin's too, since a key is personal, with the mounted model providers a credential may name; the local socket owns none and is refused.
 * @param dependencies The database and the mounted model providers.
 * @returns The handler.
 */
export function createCredentialsList(
  dependencies: Pick<CredentialsDependencies, 'database' | 'providers'>,
): Handler<'credentialsList'> {
  return async (_input, context) => {
    const owner = memberOf(context.scope);
    if (!owner.ok) return owner;
    const listed = await listCredentials(dependencies.database, owner.value);
    if (!listed.ok) return listed;
    const providers = dependencies.providers.map(
      ({ id, name, labels, logins }): OutputOf<'credentialsList'>['providers'][number] => ({
        id,
        name,
        labels: { ...labels },
        subscription: logins === undefined ? 'token' : 'login',
      }),
    );
    return ok({ credentials: listed.value.map(shown), providers });
  };
}

/** One credential value: printable, with no spaces or line breaks, as every credential but a login file is. */
const oneValue = /^[!-~]{1,4096}$/;

/**
 * Builds the handler that stores one of the caller's credentials after one tiny model call proves it works, or, for a provider whose subscriptions are logins, after the login is read; the value is never returned.
 * @param dependencies The database, the sealing key and the upstream.
 * @returns The handler.
 */
export function createCredentialsAdd(
  dependencies: CredentialsDependencies,
): Handler<'credentialsAdd'> {
  return async (input, context) => {
    const member = memberOf(context.scope);
    if (!member.ok) return member;
    const key = sealingKey(dependencies.secretKey);
    if (!key.ok) return key;
    const { provider, kind, value } = input;
    const mounted = dependencies.providers.find((entry) => entry.id === provider);
    if (mounted !== undefined && mounted.logins === undefined && !oneValue.test(value))
      return err(problem(errors, 'error_credential_value_invalid', { provider }));
    const checked = await checkWith(dependencies, provider, { kind, value });
    if (!checked.ok) return checked;
    const fields = { member: member.value, provider, kind, value };
    const stored = await storeCredential(
      dependencies.database,
      key.value,
      { ...fields, checked: checked.value, at: new Date() },
      mounted?.logins?.read,
    );
    return stored.ok ? ok(shown(stored.value)) : stored;
  };
}

/**
 * Builds the handler that retires one of the caller's own credentials; someone else's is not found.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createCredentialsRemove(
  dependencies: Pick<CredentialsDependencies, 'database'>,
): Handler<'credentialsRemove'> {
  return async (input, context) => {
    const member = memberOf(context.scope);
    if (!member.ok) return member;
    const retired = await retireCredential(dependencies.database, member.value, input.credentialId);
    return retired.ok ? ok(shown(retired.value)) : retired;
  };
}

/**
 * Checks a stored credential: a login is renewed, which proves the token its renewal spends and saves the renewed login; any other credential gets one tiny model call.
 * @param dependencies The database and the upstream.
 * @param key The sealing key.
 * @param own The credential's id, view and value.
 * @returns What the check found, or why it failed.
 */
async function checkStored(
  dependencies: CredentialsDependencies,
  key: KeyObject,
  own: { readonly id: string; readonly view: CredentialView; readonly value: string },
): Promise<Result<Checked, Problem>> {
  const { provider, kind } = own.view;
  const logins = dependencies.providers.find((entry) => entry.id === provider)?.logins;
  if (kind !== 'subscription' || logins === undefined)
    return checkWith(dependencies, provider, { kind, value: own.value });
  const login = logins.read(own.value);
  if (!login.ok) return login;
  const renewed = await renewStoredLogin(
    dependencies.database,
    key,
    { id: own.id, login: login.value },
    {
      read: logins.read,
      renew: (current) => logins.renew(dependencies.upstream, current, Date.now()),
    },
  );
  return renewed.ok ? ok({ state: 'active' }) : renewed;
}

/**
 * Builds the handler that checks one of the caller's own credentials and records what it found: active, limited until its reset, or broken when the provider refuses it. A ChatGPT login is renewed; any other credential gets one tiny model call.
 * @param dependencies The database, the sealing key and the upstream.
 * @returns The handler.
 */
export function createCredentialsTest(
  dependencies: CredentialsDependencies,
): Handler<'credentialsTest'> {
  return async (input, context) => {
    const member = memberOf(context.scope);
    if (!member.ok) return member;
    const key = sealingKey(dependencies.secretKey);
    if (!key.ok) return key;
    const owned = { member: member.value, id: input.credentialId };
    const own = await ownCredential(dependencies.database, key.value, owned);
    if (!own.ok) return own;
    const checked = await checkStored(dependencies, key.value, {
      id: input.credentialId,
      ...own.value,
    });
    if (!checked.ok && checked.error.code !== 'error_credential_refused') return checked;
    const mark: Mark = checked.ok ? checked.value : { state: 'broken' };
    const at = new Date();
    const marked = await markCredential(dependencies.database, input.credentialId, mark, {
      checkedAt: at,
    });
    if (!marked.ok) return marked;
    const limitedUntil = mark.state === 'limited' ? mark.until : null;
    return ok(shown({ ...own.value.view, state: mark.state, limitedUntil, lastCheckedAt: at }));
  };
}
