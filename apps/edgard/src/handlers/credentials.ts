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
  parseLogin,
  renewLogin,
  renewStoredLogin,
  retireCredential,
  errors as runtimeErrors,
  sealingKey,
  storeCredential,
  type Checked,
  type CredentialView,
  type Mark,
} from '@edgar/runtime';
import type { Handler } from '../http/pipeline';

/** What the credential handlers need: the database, EDGAR_SECRET_KEY as set, whether edgar.toml lets members lend subscriptions, and the upstream the model proxy sends through. */
export interface CredentialsDependencies {
  readonly database: Database;
  readonly secretKey: string | undefined;
  readonly lendSubscriptions: boolean;
  readonly upstream: (url: string, init: RequestInit) => Promise<Response>;
}

/**
 * Shapes a stored credential for the API, never with its value.
 * @param view The credential.
 * @returns The route's credential.
 */
function shown(view: CredentialView): OutputOf<'credentialsAdd'> {
  return {
    credentialId: view.id,
    owner: view.owner,
    provider: view.provider,
    kind: view.kind,
    lent: view.lent,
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
 * Builds the handler that lists credentials without their values, with whether subscriptions may be lent: a member's own, an admin's too, since a key is personal; only the host's local socket lists every member's.
 * @param dependencies The database and the lending switch.
 * @returns The handler.
 */
export function createCredentialsList(
  dependencies: Pick<CredentialsDependencies, 'database' | 'lendSubscriptions'>,
): Handler<'credentialsList'> {
  return async (_input, context) => {
    const owner =
      context.scope.principal.kind === 'local' ? ok(undefined) : memberOf(context.scope);
    if (!owner.ok) return owner;
    const listed = await listCredentials(dependencies.database, owner.value);
    return listed.ok
      ? ok({
          credentials: listed.value.map(shown),
          lendSubscriptions: dependencies.lendSubscriptions,
        })
      : listed;
  };
}

/**
 * Builds the handler that stores one of the caller's credentials after one tiny model call proves it works, or, for a ChatGPT login, after its auth.json is read; a lent subscription is refused unless edgar.toml lets members lend subscriptions, and the value is never returned.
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
    const { provider, kind, value, lent } = input;
    if (lent && kind === 'subscription' && !dependencies.lendSubscriptions)
      return err(problem(runtimeErrors, 'error_credential_lend_off'));
    const checked = await checkCredential(
      dependencies.upstream,
      { provider, kind, value },
      Date.now(),
    );
    if (!checked.ok) return checked;
    const stored = await storeCredential(dependencies.database, key.value, {
      member: member.value,
      provider,
      kind,
      value,
      lent,
      checked: checked.value,
      at: new Date(),
    });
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
 * Checks a stored credential: a ChatGPT login is renewed, which proves its refresh token and saves the rotated tokens; any other credential gets one tiny model call.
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
  if (provider !== 'openai' || kind !== 'subscription')
    return checkCredential(dependencies.upstream, { provider, kind, value: own.value }, Date.now());
  const login = parseLogin(own.value);
  if (!login.ok) return login;
  const renewed = await renewStoredLogin(
    dependencies.database,
    key,
    { id: own.id, login: login.value },
    (current) => renewLogin(dependencies.upstream, current, Date.now()),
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
    const marked = await markCredential(dependencies.database, input.credentialId, mark, at);
    if (!marked.ok) return marked;
    const limitedUntil = mark.state === 'limited' ? mark.until : null;
    return ok(shown({ ...own.value.view, state: mark.state, limitedUntil, lastCheckedAt: at }));
  };
}
