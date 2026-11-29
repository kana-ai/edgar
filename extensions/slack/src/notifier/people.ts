import {
  err,
  fanOut,
  ok,
  type Fetcher,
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
  readonly mention: (email: string | undefined, signal: AbortSignal) => Promise<string | undefined>;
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

const Found = z.object({ user: z.object({ id: z.string().regex(/^[UW][A-Z0-9]{2,20}$/) }) });
const Identity = z.object({
  user_id: z.string().min(1).max(40),
  bot_id: z.string().min(1).max(40),
});

/**
 * Builds the accounts of one mount: a lookup by address kept for the process, bounded, and Edgar's own identity kept once read.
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
      if (address === '') return undefined;
      const had = known.get(address);
      if (had !== undefined && (had.id !== undefined || Date.now() - had.at < missMilliseconds)) {
        return had.id;
      }
      const request = {
        method: 'users.lookupByEmail',
        query: { email: address },
        target: undefined,
      };
      const answer = await slack({ ...request, token, fetch: access.fetch }, signal);
      if (!answer.ok)
        return answer.error.vendorCode === 'users_not_found'
          ? remember(address, undefined)
          : undefined;
      const found = Found.safeParse(answer.value);
      return found.success ? remember(address, found.data.user.id) : undefined;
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
 * Looks up several people, at most four at once; once the lookups are cancelled or run out of time, nobody is named, as a failed lookup names nobody.
 * @param people The mount's accounts.
 * @param emails The addresses, in order.
 * @param signal Cancels the lookups.
 * @returns The Slack user ids in the same order, `undefined` for a person not found.
 */
export async function mentions(
  people: Accounts,
  emails: readonly (string | undefined)[],
  signal: AbortSignal,
): Promise<readonly (string | undefined)[]> {
  const bounds = { limit: lookupsAtOnce, signal, timeoutMilliseconds: lookupsMilliseconds };
  const found = await fanOut(emails, bounds, async (email, _index, joined) =>
    ok(await people.mention(email, joined)),
  );
  return found.ok ? found.value : [];
}
