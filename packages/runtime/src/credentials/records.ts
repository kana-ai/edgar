import type { KeyObject } from 'node:crypto';
import { err, memberId, ok, problem, type MemberId, type Problem, type Result } from '@edgar/core';
import { read, transaction, type Database, type DatabaseTransaction } from '@edgar/database';
import { errors } from '../error';
import type { CredentialKind } from '../proxy/credentials';
import type { Vendor } from '../port/provider';
import { seal, unseal } from './cipher';
import type { Login, ProviderLogins } from '../port/provider';
import type { Checked } from './probe';
import type { Mark } from './rotation';

/** A stored credential as its owner sees it: never its value, only an API key's hint. */
export interface CredentialView {
  readonly id: string;
  readonly owner: string;
  readonly provider: Vendor;
  readonly kind: CredentialKind;
  readonly hint: string | null;
  readonly state: 'active' | 'limited' | 'broken' | 'retired';
  readonly limitedUntil: Date | null;
  readonly lastCheckedAt: Date | null;
  readonly createdAt: Date;
}

/** A credential to store: whose it is, what it is, and what its check found. */
export interface NewCredential {
  readonly member: MemberId;
  readonly provider: Vendor;
  readonly kind: CredentialKind;
  readonly value: string;
  readonly checked: Checked;
  readonly at: Date;
}

/**
 * Reads the views of the credentials that match a filter, newest last.
 * @param reader The database or an open transaction.
 * @param filter The ids or owner to keep, and whether retired ones count.
 * @returns The views.
 */
async function viewsOf(
  reader: Database | DatabaseTransaction,
  filter: { readonly id?: string; readonly member?: MemberId; readonly retired: boolean },
): Promise<readonly CredentialView[]> {
  let query = reader
    .selectFrom('credentials')
    .innerJoin('members', 'members.id', 'credentials.member_id')
    .select([
      'credentials.id',
      'members.email as owner',
      'credentials.provider',
      'credentials.kind',
      'credentials.hint',
      'credentials.state',
      'credentials.limited_until as limitedUntil',
      'credentials.last_checked_at as lastCheckedAt',
      'credentials.created_at as createdAt',
    ])
    .orderBy('credentials.created_at')
    .orderBy('credentials.id')
    .limit(1000);
  if (filter.id !== undefined) query = query.where('credentials.id', '=', filter.id);
  if (filter.member !== undefined) query = query.where('credentials.member_id', '=', filter.member);
  if (!filter.retired) query = query.where('credentials.state', '<>', 'retired');
  return query.execute();
}

/**
 * Reads the value a credential is sealed with: a subscription of a provider whose subscriptions are logins is read and kept as the provider stores it, with only the fields EDGAR uses, so an API key in the file is never stored; any other credential is kept as given.
 * @param credential The credential.
 * @param read Reads a login of the credential's provider, when its subscriptions are logins.
 * @returns The value to seal, or why the login cannot be read.
 */
function sealedValue(
  credential: NewCredential,
  read: ProviderLogins['read'] | undefined,
): Result<string, Problem> {
  if (credential.kind !== 'subscription' || read === undefined) return ok(credential.value);
  const login = read(credential.value);
  return login.ok ? ok(login.value.text) : login;
}

/**
 * Reads the hint an owner knows a credential by: the last four characters of an API key, and none for a subscription, whose value is a token or a login.
 * @param credential The credential.
 * @returns The hint, or null.
 */
function hintOf(credential: Pick<NewCredential, 'kind' | 'value'>): string | null {
  switch (credential.kind) {
    case 'api_key':
      return credential.value.slice(-4);
    case 'subscription':
      return null;
    default:
      credential.kind satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Seals and stores a credential that passed its check, with its hint.
 * @param database The typed database.
 * @param key The sealing key.
 * @param credential The credential and its check.
 * @param read Reads a login of the credential's provider, when its subscriptions are logins.
 * @returns Its view, why its login cannot be read, or the database failure.
 */
export async function storeCredential(
  database: Database,
  key: KeyObject,
  credential: NewCredential,
  read?: ProviderLogins['read'],
): Promise<Result<CredentialView, Problem>> {
  const value = sealedValue(credential, read);
  if (!value.ok) return value;
  const limited = credential.checked.state === 'limited' ? credential.checked.until : null;
  return transaction(database, async (open) => {
    const row = await open
      .insertInto('credentials')
      .values({
        member_id: credential.member,
        provider: credential.provider,
        kind: credential.kind,
        sealed: seal(key, value.value),
        hint: hintOf(credential),
        state: credential.checked.state,
        limited_until: limited,
        last_checked_at: credential.at,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const [view] = await viewsOf(open, { id: row.id, retired: false });
    return view === undefined
      ? err(problem(errors, 'error_credential_not_found', { credential: row.id }))
      : ok(view);
  });
}

/**
 * Lists a member's own credentials that are not retired; nobody lists another member's, an admin included.
 * @param database The typed database.
 * @param member The owner.
 * @returns The views, or the database failure.
 */
export function listCredentials(
  database: Database,
  member: MemberId,
): Promise<Result<readonly CredentialView[], Problem>> {
  return read(database, (reader) => viewsOf(reader, { member, retired: false }));
}

/**
 * Retires one of a member's own credentials; its sealed value stays, so the proxy keeps redacting it.
 * @param database The typed database.
 * @param member The member asking.
 * @param id The credential.
 * @returns Its view, or `error_credential_not_found` when it is not theirs or already retired.
 */
export async function retireCredential(
  database: Database,
  member: MemberId,
  id: string,
): Promise<Result<CredentialView, Problem>> {
  return transaction(database, async (open) => {
    const retired = await open
      .updateTable('credentials')
      .set({ state: 'retired', limited_until: null, updated_at: new Date() })
      .where('id', '=', id)
      .where('member_id', '=', member)
      .where('state', '<>', 'retired')
      .returning('id')
      .executeTakeFirst();
    const [view] = retired === undefined ? [] : await viewsOf(open, { id, retired: true });
    return view === undefined
      ? err(problem(errors, 'error_credential_not_found', { credential: id }))
      : ok(view);
  });
}

/**
 * Reads one of a member's own credentials that is not retired, with its value, for a check.
 * @param database The typed database.
 * @param key The sealing key.
 * @param owned The member and the credential.
 * @returns The view and the value, `error_credential_not_found`, or `error_credential_unreadable`.
 */
export async function ownCredential(
  database: Database,
  key: KeyObject,
  owned: { readonly member: MemberId; readonly id: string },
): Promise<Result<{ readonly view: CredentialView; readonly value: string }, Problem>> {
  const found = await read(database, async (reader) => ({
    views: await viewsOf(reader, { id: owned.id, member: owned.member, retired: false }),
    sealed: await reader
      .selectFrom('credentials')
      .select('sealed')
      .where('id', '=', owned.id)
      .executeTakeFirst(),
  }));
  if (!found.ok) return found;
  const [view] = found.value.views;
  const sealed = found.value.sealed?.sealed;
  if (view === undefined || sealed === undefined)
    return err(problem(errors, 'error_credential_not_found', { credential: owned.id }));
  const value = unseal(key, sealed, owned.id);
  return value.ok ? ok({ view, value: value.value }) : value;
}

/** A stored credential a mark was written to: whose it is, what it is, and the mark. */
export interface MarkedCredential {
  readonly member: MemberId;
  readonly provider: Vendor;
  readonly kind: CredentialKind;
  readonly mark: Mark;
}

/** Tells someone of a mark in the transaction that wrote it, such as queuing a notice for the credential's owner. */
export type MarkTold = (open: DatabaseTransaction, marked: MarkedCredential) => Promise<void>;

/**
 * Marks a credential active, limited until a time, or broken; a retired one stays retired, and only a credential the mark was written to is told, in the same transaction.
 * @param database The typed database.
 * @param id The credential.
 * @param mark The new state.
 * @param after When an owner's check found it, if this mark comes from one, and who is told of the mark.
 * @param after.checkedAt When an owner's check found it.
 * @param after.told Told of the mark in its transaction.
 * @returns Nothing, or the database failure.
 */
export async function markCredential(
  database: Database,
  id: string,
  mark: Mark,
  after: { readonly checkedAt?: Date; readonly told?: MarkTold } = {},
): Promise<Result<void, Problem>> {
  const { checkedAt, told } = after;
  return transaction(database, async (open) => {
    const marked = await open
      .updateTable('credentials')
      .set({
        state: mark.state,
        limited_until: mark.state === 'limited' ? mark.until : null,
        updated_at: new Date(),
        ...(checkedAt === undefined ? {} : { last_checked_at: checkedAt }),
      })
      .where('id', '=', id)
      .where('state', '<>', 'retired')
      .returning(['member_id', 'provider', 'kind'])
      .executeTakeFirst();
    if (marked !== undefined && told !== undefined)
      await told(open, {
        member: memberId.parse(marked.member_id),
        provider: marked.provider,
        kind: marked.kind,
        mark,
      });
    return ok(undefined);
  });
}

/** How a stored login is read and renewed: the provider's reader, and its renewal bound to the upstream, which makes no database call. */
export interface LoginRenewal {
  readonly read: ProviderLogins['read'];
  readonly renew: (login: Login) => Promise<Result<Login, Problem>>;
}

/**
 * Opens a sealed login.
 * @param key The sealing key.
 * @param id The credential.
 * @param row Its sealed value, if it is stored and not retired.
 * @param readLogin Reads the provider's login.
 * @returns The login, `error_credential_not_found`, `error_credential_unreadable` or why the login cannot be read.
 */
function openLogin(
  key: KeyObject,
  id: string,
  row: { readonly sealed: Uint8Array } | undefined,
  readLogin: ProviderLogins['read'],
): Result<Login, Problem> {
  if (row === undefined)
    return err(problem(errors, 'error_credential_not_found', { credential: id }));
  const value = unseal(key, row.sealed, id);
  return value.ok ? readLogin(value.value) : value;
}

/**
 * Reads a stored login that is not retired.
 * @param database The typed database.
 * @param key The sealing key.
 * @param id The credential.
 * @param readLogin Reads the provider's login.
 * @returns The login, or why it cannot be read.
 */
async function storedLogin(
  database: Database,
  key: KeyObject,
  id: string,
  readLogin: ProviderLogins['read'],
): Promise<Result<Login, Problem>> {
  const row = await read(database, (reader) =>
    reader
      .selectFrom('credentials')
      .select('sealed')
      .where('id', '=', id)
      .where('state', '<>', 'retired')
      .executeTakeFirst(),
  );
  return row.ok ? openLogin(key, id, row.value, readLogin) : row;
}

/**
 * Renews a stored login and saves it in the same transaction that marks it active. A login that another request renewed since the caller read it is used as stored; a renewal refused because another worker renewed it meanwhile gives that worker's login; when two renew at once, the one saved first wins.
 * @param database The typed database.
 * @param key The sealing key.
 * @param stored The credential and its login as the caller read it.
 * @param renewal Reads the provider's login and renews it.
 * @returns The login to use, or why it could not be renewed.
 */
export async function renewStoredLogin(
  database: Database,
  key: KeyObject,
  stored: { readonly id: string; readonly login: Login },
  renewal: LoginRenewal,
): Promise<Result<Login, Problem>> {
  const { id } = stored;
  const before = await storedLogin(database, key, id, renewal.read);
  if (!before.ok || before.value.accessToken !== stored.login.accessToken) return before;
  const renewed = await renewal.renew(before.value);
  if (!renewed.ok) {
    const after = await storedLogin(database, key, id, renewal.read);
    return after.ok && after.value.renewal !== before.value.renewal ? after : renewed;
  }
  return transaction(database, async (open) => {
    const row = await open
      .selectFrom('credentials')
      .select('sealed')
      .where('id', '=', id)
      .where('state', '<>', 'retired')
      .forUpdate()
      .executeTakeFirst();
    const latest = openLogin(key, id, row, renewal.read);
    if (!latest.ok || latest.value.renewal !== before.value.renewal) return latest;
    await open
      .updateTable('credentials')
      .set({
        sealed: seal(key, renewed.value.text),
        state: 'active',
        limited_until: null,
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    return ok(renewed.value);
  });
}
