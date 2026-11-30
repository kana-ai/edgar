import type { KeyObject } from 'node:crypto';
import { ok, type Problem, type Result } from '@edgar/core';
import { read, type Database } from '@edgar/database';
import { sql } from 'kysely';
import type { CredentialStore } from '../proxy/credentials';
import type { Vendor } from '../proxy/usage';
import { unseal } from './cipher';
import { loginSecrets, parseLogin, renewLogin } from './login';
import { markCredential, renewStoredLogin } from './records';
import {
  rotatingStore,
  type Candidate,
  type Renewals,
  type Rests,
  type WorkspaceCredential,
} from './rotation';

/** What one session's store reads from: the database, the sealing key, its run and session, the workspace credentials, the upstream a ChatGPT login is renewed through, whether edgar.toml lets members lend subscriptions, the worker's renewals and rests, and where failures and seen values go. */
export interface SessionSource {
  readonly database: Database;
  readonly key: KeyObject;
  readonly runId: string;
  readonly sessionId: string;
  readonly providerOf: (host: string) => Vendor | undefined;
  readonly workspace: (host: string) => readonly WorkspaceCredential[];
  readonly upstream: (url: string, init: RequestInit) => Promise<Response>;
  readonly lendSubscriptions: boolean;
  readonly renewals: Renewals;
  readonly seen: Set<string>;
  readonly rests: Rests;
  readonly lost: (failure: Problem) => void;
}

/**
 * Opens one stored credential as a candidate; an OpenAI subscription is a ChatGPT login, sent with its access token.
 * @param row The credential's id, kind and state.
 * @param value Its opened value.
 * @param provider Its provider.
 * @returns The candidate, or why its login cannot be read.
 */
function candidateOf(
  row: { readonly id: string; readonly kind: Candidate['kind']; readonly state: string },
  value: string,
  provider: Vendor,
): Result<Candidate, Problem> {
  const base = { id: row.id, kind: row.kind, value, limited: row.state === 'limited' };
  if (provider !== 'openai' || row.kind !== 'subscription') return ok(base);
  const login = parseLogin(value);
  return login.ok ? ok({ ...base, value: login.value.accessToken, login: login.value }) : login;
}

/**
 * Reads the stored credentials a run may use for one provider, in order: subscriptions (Claude tokens or ChatGPT logins), then API keys; a run uses those of the member who started it, the API keys other members lend, and, when edgar.toml lets members lend subscriptions, the subscriptions they lend; within each kind the requester's come first, then the oldest. A limited one counts again once its reset passed, and one that cannot be decrypted or read is reported and skipped.
 * @param source The session's source.
 * @param provider The provider.
 * @returns The candidates, or the database failure.
 */
async function candidatesOf(
  source: SessionSource,
  provider: Vendor,
): Promise<Result<readonly Candidate[], Problem>> {
  const now = new Date();
  const rows = await read(source.database, (reader) =>
    reader
      .selectFrom('credentials')
      .innerJoin('runs', (join) => join.onTrue())
      .select(['credentials.id', 'credentials.kind', 'credentials.sealed', 'credentials.state'])
      .where('runs.id', '=', source.runId)
      .where('credentials.provider', '=', provider)
      .where((where) =>
        where.or([
          where('credentials.state', '=', 'active'),
          where.and([
            where('credentials.state', '=', 'limited'),
            where('credentials.limited_until', '<=', now),
          ]),
        ]),
      )
      .where((where) =>
        where.or([
          where('credentials.member_id', '=', where.ref('runs.requested_by')),
          where.and([
            where('credentials.lent', '=', true),
            where.or([
              where('credentials.kind', '=', 'api_key'),
              where.lit(source.lendSubscriptions),
            ]),
          ]),
        ]),
      )
      .orderBy(sql`credentials.kind = 'subscription'`, 'desc')
      .orderBy(sql`credentials.member_id IS NOT DISTINCT FROM runs.requested_by`, 'desc')
      .orderBy('credentials.created_at')
      .orderBy('credentials.id')
      .execute(),
  );
  if (!rows.ok) return rows;
  return ok(
    rows.value.flatMap((row) => {
      const value = unseal(source.key, row.sealed, row.id);
      const candidate = value.ok ? candidateOf(row, value.value, provider) : value;
      if (!candidate.ok) source.lost(candidate.error);
      return candidate.ok ? [candidate.value] : [];
    }),
  );
}

/**
 * Builds the credential store of one session: stored subscriptions, then the workspace's tokens, then API keys, the workspace key last; each stored credential that answers is recorded as the payer of its request, and a ChatGPT login is renewed through the upstream and saved before it is used.
 * @param source The session's source.
 * @returns The store.
 */
export function memberCredentials(source: SessionSource): CredentialStore {
  return rotatingStore({
    candidates: (host) => {
      const provider = source.providerOf(host);
      return provider === undefined ? Promise.resolve(ok([])) : candidatesOf(source, provider);
    },
    workspace: source.workspace,
    perModel: (host) => source.providerOf(host) === 'openai',
    mark: (id, mark) => markCredential(source.database, id, mark),
    renew: (id, login) =>
      renewStoredLogin(source.database, source.key, { id, login }, (current) =>
        renewLogin(source.upstream, current, Date.now()),
      ),
    renewals: source.renewals,
    paid: async (id, requestKey) => {
      const written = await read(source.database, (writer) =>
        writer
          .insertInto('credential_usage')
          .values({ session_id: source.sessionId, request_key: requestKey, credential_id: id })
          .execute(),
      );
      return written.ok ? ok(undefined) : written;
    },
    lost: source.lost,
    seen: source.seen,
    rests: source.rests,
    now: () => Date.now(),
  });
}

/**
 * Decrypts every stored credential, retired ones included, so the proxy redacts them from the start; a ChatGPT login gives each of its tokens, and one that cannot be decrypted is reported and skipped.
 * @param database The typed database.
 * @param key The sealing key.
 * @param lost Where an unreadable credential is reported.
 * @returns The values, or the database failure.
 */
export async function credentialSecrets(
  database: Database,
  key: KeyObject,
  lost: (failure: Problem) => void,
): Promise<Result<readonly string[], Problem>> {
  const rows = await read(database, (reader) =>
    reader.selectFrom('credentials').select(['id', 'provider', 'kind', 'sealed']).execute(),
  );
  if (!rows.ok) return rows;
  return ok(
    rows.value.flatMap((row) => {
      const value = unseal(key, row.sealed, row.id);
      if (!value.ok) lost(value.error);
      if (!value.ok) return [];
      const login =
        row.provider === 'openai' && row.kind === 'subscription'
          ? parseLogin(value.value)
          : undefined;
      return login?.ok === true ? loginSecrets(login.value) : [value.value];
    }),
  );
}
