import type { Workspace } from '@edgar/configuration';
import {
  err,
  fanOut,
  ok,
  problem,
  type Environment,
  type ExtensionMount,
  type PersonalSender,
  type Problems,
  type Result,
} from '@edgar/core';
import { parseDatabaseURL, withConnection, type DatabaseURL } from '@edgar/database';
import { errors } from '../error';
import { failures, pass, skip, warning, type Check } from '../report/check';
import { found } from './prices';

/** Reads the sign-in addresses of the active members with no linked chat account, or undefined when the database has no members yet because edgard never migrated it; replaced in tests. */
export type ReadUnlinkedMembers = (
  url: DatabaseURL,
) => Promise<Result<readonly string[] | undefined, Problems>>;

/** How many members are looked up at once. */
const lookupsAtOnce = 4;

/** How long the lookups may take together. */
const lookupsMilliseconds = 60_000;

/**
 * Reads the address of one `members` row.
 * @param row The row.
 * @returns The address, or none when the row has no text address.
 */
function emailIn(row: unknown): readonly string[] {
  if (typeof row !== 'object' || row === null || !('email' in row)) return [];
  return typeof row.email === 'string' ? [row.email] : [];
}

/**
 * Connects once and reads the addresses of the active members with no linked chat account.
 * @param url The parsed database URL.
 * @returns The addresses in order, undefined before the first migration, or every problem.
 */
async function readUnlinkedMembers(
  url: DatabaseURL,
): Promise<Result<readonly string[] | undefined, Problems>> {
  const result = await withConnection(url, async (query) => {
    const [table] = await query("SELECT to_regclass('members') IS NOT NULL AS found");
    if (!found(table)) return undefined;
    const rows = await query(
      "SELECT email FROM members WHERE archived_at IS NULL AND chat_user IS NULL AND email <> '' ORDER BY email",
    );
    return rows.flatMap(emailIn);
  });
  return result.ok ? ok(result.value) : err(result.error);
}

/**
 * Finds the chat sender edgard links people with: the personal sender of the first notifier that sends chat, in mount order, built with the host's own fetcher so the mount reaches only the hosts it declares.
 * @param mounts The mounted extensions.
 * @param environment The workspace's variables.
 * @returns The mount and its sender, or undefined when no notifier sends chat.
 */
function chatSender(
  mounts: readonly Pick<ExtensionMount, 'mountId' | 'notifier'>[],
  environment: Environment,
): { readonly mountId: string; readonly sender: PersonalSender } | undefined {
  const context = { environment, fetch };
  for (const mount of mounts) {
    const built = mount.notifier?.(context);
    const sender = built?.ok === true ? built.value.personal : undefined;
    if (sender?.channel === 'chat') return { mountId: mount.mountId, sender };
  }
  return undefined;
}

/**
 * Looks each address up in the chat service, at most four at once and for a minute in all; a failed, cancelled or timed out lookup stops them all, since nobody can then be called not found.
 * @param lookup The chat sender's lookup.
 * @param emails The addresses.
 * @returns The addresses the chat service finds nobody at, in order, or why it could not tell.
 */
async function unfound(
  lookup: NonNullable<PersonalSender['lookup']>,
  emails: readonly string[],
): Promise<Result<readonly string[], string>> {
  const bounds = {
    limit: lookupsAtOnce,
    signal: new AbortController().signal,
    timeoutMilliseconds: lookupsMilliseconds,
  };
  const looked = await fanOut(emails, bounds, async (email, _index, signal) => {
    const account = await lookup(email, signal);
    if (!account.ok) return account;
    return ok(account.value === undefined ? [email] : []);
  });
  if (looked.ok) return ok(looked.value.flat());
  return err(looked.error.code === 'failed' ? looked.error.first.code : looked.error.code);
}

/**
 * Checks that the chat service finds every active member with no linked chat account by the address they sign in with, since a notice that names someone it cannot find shows their bare name; a lookup that fails is said to be unchecked, never not found.
 * @param workspace The loaded workspace, or undefined when it did not load.
 * @param mounts The mounted extensions, or undefined when the configuration did not load.
 * @param environment The workspace's variables.
 * @param read Reads the members with no linked chat account.
 * @returns No line without a chat notifier; else one pass, one warning per member not found, one warning when the lookups failed, one failure per database problem, or one skip.
 */
export async function checkChatAccounts(
  workspace: Workspace | undefined,
  mounts: readonly Pick<ExtensionMount, 'mountId' | 'notifier'>[] | undefined,
  environment: Environment,
  read: ReadUnlinkedMembers = readUnlinkedMembers,
): Promise<readonly Check[]> {
  const name = 'chat accounts';
  if (workspace === undefined) return [skip(name, 'skipped until the workspace loads')];
  if (mounts === undefined) return [skip(name, 'skipped until the extensions load')];
  const chat = chatSender(mounts, environment);
  if (chat === undefined) return [];
  const lookup = chat.sender.lookup;
  if (lookup === undefined) return [skip(name, 'the mounted chat extension cannot look people up')];
  const variable = workspace.file.database.url_variable;
  const url = parseDatabaseURL(environment[variable] ?? '', variable);
  if (!url.ok) return [skip(name, 'skipped until the database URL is set')];
  const unlinked = await read(url.value);
  if (!unlinked.ok) return failures(name, unlinked.error);
  if (unlinked.value === undefined)
    return [skip(name, 'skipped until edgard applies the migrations, on its first start')];
  const { mountId, sender } = chat;
  const { service } = sender;
  const missing = await unfound(lookup, unlinked.value);
  if (!missing.ok) {
    const reason = missing.error;
    const down = problem(errors, 'error_chat_lookup_unavailable', { service, reason });
    return [{ ...warning(name, down), mount: mountId }];
  }
  if (missing.value.length === 0)
    return [
      {
        ...pass(name, `${service} finds every active member with no linked account`),
        mount: mountId,
      },
    ];
  return missing.value.map((email) => {
    const nobody = problem(errors, 'error_member_chat_unfound', { service, email });
    return { ...warning(name, nobody), mount: mountId };
  });
}
