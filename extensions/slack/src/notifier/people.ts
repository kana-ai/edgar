import {
  err,
  fanOut,
  ok,
  type Fetcher,
  type NoticePerson,
  type PersonalAccount,
  type ProviderError,
  type Result,
  type Secret,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer } from '../client/mapping';
import { slack } from '../client/api';

/** The token and the host's fetcher, which every Slack call needs. */
export interface SlackAccess {
  readonly environment: { readonly SLACK_BOT_TOKEN: Secret };
  readonly fetch: Fetcher;
}

/** Edgar's own account in Slack: the bot user and the bot that post its messages. */
export interface OwnAccount {
  readonly userId: string;
  readonly botId: string;
}

/** Who is who in Slack for one mount: people by address, and Edgar's own bot. */
export interface Accounts {
  readonly mention: (
    email: string | undefined,
    signal: AbortSignal,
  ) => Promise<Result<string | undefined, ProviderError>>;
  readonly own: (signal: AbortSignal) => Promise<Result<OwnAccount, ProviderError>>;
}

/** The most people one mount remembers; the oldest is forgotten first. */
const maximumPeople = 1000;

/** How long a miss is kept before Slack is asked again: somebody may have joined since. */
const missMilliseconds = 6 * 60 * 60 * 1000;

/** How many people are looked up at once. */
const lookupsAtOnce = 4;

/** How long the lookups for one message may take together. */
const lookupsMilliseconds = 60_000;

const Found = z.object({
  user: z.object({
    id: z.string().regex(/^[UW][A-Z0-9]{2,20}$/),
    name: z.string().optional(),
    profile: z
      .object({ display_name: z.string().optional(), real_name: z.string().optional() })
      .optional(),
  }),
});
const Identity = z.object({
  user_id: z.string().min(1).max(40),
  bot_id: z.string().min(1).max(40),
});

/**
 * Looks a person up in Slack by the address they signed in with: their user id, and the name Slack shows for them (their display name, else their real name, else their user name, else the id), cut to 120 characters.
 * @param access The token and the fetcher.
 * @param email The address.
 * @param signal Cancels the lookup.
 * @returns The account, undefined when Slack knows nobody with that address, or Slack's failure, a bad answer included.
 */
export async function lookup(
  access: SlackAccess,
  email: string,
  signal: AbortSignal,
): Promise<Result<PersonalAccount | undefined, ProviderError>> {
  const query = { email: email.trim().toLowerCase() };
  const request = { method: 'users.lookupByEmail', query, target: undefined };
  const token = access.environment.SLACK_BOT_TOKEN;
  const answer = await slack({ ...request, token, fetch: access.fetch }, signal);
  if (!answer.ok && answer.error.vendorCode === 'users_not_found') return ok(undefined);
  if (!answer.ok) return answer;
  const found = Found.safeParse(answer.value);
  const call = { operation: request.method, target: undefined, read: true };
  if (!found.success) return err(badAnswer(call, found.error.issues));
  const { id, name, profile } = found.data.user;
  const shown = [profile?.display_name, profile?.real_name, name];
  const handle = shown.find((each) => (each ?? '') !== '') ?? id;
  return ok({ user: id, handle: handle.slice(0, 120) });
}

/**
 * Builds the accounts of one mount: a lookup by address kept for the process, bounded, and Edgar's own identity kept once read; a lookup Slack may answer later is a failure, so the post waits for it, and one it refuses for good names nobody.
 * @param access The token and the fetcher.
 * @returns The accounts.
 */
export function accounts(access: SlackAccess): Accounts {
  const known = new Map<string, { readonly id: string | undefined; readonly at: number }>();
  let self: OwnAccount | undefined;
  const token = access.environment.SLACK_BOT_TOKEN;
  const remember = (email: string, id: string | undefined): string | undefined => {
    known.delete(email);
    if (known.size >= maximumPeople) known.delete(known.keys().next().value ?? '');
    known.set(email, { id, at: Date.now() });
    return id;
  };
  return {
    mention: async (email, signal) => {
      const address = email?.trim().toLowerCase() ?? '';
      if (address === '') return ok(undefined);
      const had = known.get(address);
      if (had !== undefined && (had.id !== undefined || Date.now() - had.at < missMilliseconds)) {
        return ok(had.id);
      }
      const found = await lookup(access, address, signal);
      if (!found.ok) return found.error.retry === 'permanent' ? ok(undefined) : found;
      return ok(remember(address, found.value?.user));
    },
    own: async (signal) => {
      if (self !== undefined) return ok(self);
      const request = { method: 'auth.test', target: undefined, token, fetch: access.fetch };
      const answer = await slack(request, signal);
      if (!answer.ok) return answer;
      const identity = Identity.safeParse(answer.value);
      const call = { operation: 'auth.test', target: undefined, read: true };
      if (!identity.success) return err(badAnswer(call, identity.error.issues));
      self = { userId: identity.data.user_id, botId: identity.data.bot_id };
      return ok(self);
    },
  };
}

/**
 * Finds the Slack account of a person a notice names: the account they linked in EDGAR, else the first account one of their addresses finds, in the order EDGAR knows them, else nobody.
 * @param people The mount's accounts.
 * @param person The person, if any.
 * @param signal Cancels the lookups.
 * @returns Their Slack user id, `undefined` for nobody, or the first lookup that failed.
 */
export async function chatAccountOf(
  people: Accounts,
  person: NoticePerson | undefined,
  signal: AbortSignal,
): Promise<Result<string | undefined, ProviderError>> {
  if (person === undefined) return ok(undefined);
  if (person.chatUser !== undefined) return ok(person.chatUser);
  for (const email of new Set([...(person.emails ?? []), person.email])) {
    const found = await people.mention(email, signal);
    if (!found.ok || found.value !== undefined) return found;
  }
  return ok(undefined);
}

/**
 * Finds the Slack accounts of several people, at most four at once; once the lookups are cancelled or run out of time, nobody is named.
 * @param people The mount's accounts.
 * @param persons The people, in order.
 * @param signal Cancels the lookups.
 * @returns The Slack user ids in the same order, `undefined` for a person not found, or the first lookup that failed.
 */
export async function mentions(
  people: Accounts,
  persons: readonly NoticePerson[],
  signal: AbortSignal,
): Promise<Result<readonly (string | undefined)[], ProviderError>> {
  const bounds = { limit: lookupsAtOnce, signal, timeoutMilliseconds: lookupsMilliseconds };
  const found = await fanOut(persons, bounds, (person, _index, joined) =>
    chatAccountOf(people, person, joined),
  );
  if (found.ok) return found;
  return found.error.code === 'failed' ? err(found.error.first) : ok([]);
}
