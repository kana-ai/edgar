import { resolveScope, rolesOf } from '@edgar/access';
import { AccessSection } from '@edgar/configuration';
import { memberId, ok, type MemberId } from '@edgar/core';
import {
  createDatabase,
  defaultSessionLimits,
  jsonb,
  parseDatabaseURL,
  runRow,
  stepRow,
  type Database,
  type RunsTable,
  type StepsTable,
} from '@edgar/database';
import type { z } from 'zod';
import type { AllowedCode, GrantStore } from '../../src/handlers/grants';
import type { HandlerContext } from '../../src/http/pipeline';

const anyone = memberId.parse('0195f0a0-0000-7000-8000-000000000001');

/**
 * Opens the scope of an email under an `[access]` section, the way the pipeline does.
 * @param email The signed-in email.
 * @param access The raw `[access]` section.
 * @param member The member the email resolves to, when a test stored one.
 * @returns The handler context with that scope.
 */
export async function contextOf(
  email: string,
  access: z.input<typeof AccessSection>,
  member: MemberId = anyone,
): Promise<HandlerContext> {
  const scope = await resolveScope(
    {
      authentications: [async () => ok({ subject: email, email })],
      members: async () => ok({ id: member, roles: rolesOf(AccessSection.parse(access), email) }),
      refused: () => undefined,
    },
    new Request('http://localhost/v1/account'),
  );
  if (!scope.ok) throw new Error(`no scope for ${email}: ${scope.error.code}`);
  return { scope: scope.value, signal: new AbortController().signal };
}

/**
 * Builds a parsed run row for pure tests.
 * @param overrides The columns that differ from a running run.
 * @returns The parsed run.
 */
export function runRecord(
  overrides: Partial<z.input<typeof runRow>> = {},
): z.output<typeof runRow> {
  return runRow.parse({
    id: '0195f0a0-0000-7000-8000-0000000000a1',
    project_id: '0195f0a0-0000-7000-8000-0000000000b1',
    workflow: 'card.flow',
    workflow_fingerprint: 'fingerprint',
    release: 'release',
    trigger_key: 'feeder:card-1',
    title: 'Fix the login page',
    ticket: 'WEB-1',
    requested_by: null,
    retry_of: null,
    retry_from_stage: null,
    status: 'running',
    epoch: 1,
    event_count: 7,
    internal_retries: 0,
    waiting_on: null,
    wait_signal: null,
    wake_at: null,
    ready_at: new Date('2026-01-01T10:00:00Z'),
    cancel_requested_at: null,
    budget_micro_usd: 12_000_000,
    spent_micro_usd: 1_239_999,
    deadline_at: new Date('2026-01-02T10:00:00Z'),
    deadline_seconds: null,
    settings: {},
    input: {},
    failure: null,
    park_reason: null,
    priority: 2,
    created_at: new Date('2026-01-01T10:00:00Z'),
    started_at: new Date('2026-01-01T10:00:10Z'),
    finished_at: null,
    updated_at: new Date('2026-01-01T10:00:10Z'),
    ...overrides,
  });
}

/**
 * Builds a parsed step row for pure tests.
 * @param overrides The columns that differ from a finished agent step.
 * @returns The parsed step.
 */
export function stepRecord(
  overrides: Partial<z.input<typeof stepRow>> = {},
): z.output<typeof stepRow> {
  return stepRow.parse({
    id: '0195f0a0-0000-7000-8000-0000000000c1',
    run_id: '0195f0a0-0000-7000-8000-0000000000a1',
    name: 'plan',
    seq: 1,
    stage: 0,
    kind: 'agent',
    display: 'model',
    status: 'succeeded',
    attempt: 1,
    iteration: 0,
    jump_to: null,
    max_attempts: 3,
    delivery: null,
    call_key: null,
    possibly_sent: false,
    ready_at: new Date('2026-01-01T10:00:10Z'),
    input: null,
    output: null,
    failure: null,
    started_at: new Date('2026-01-01T10:00:20Z'),
    finished_at: new Date('2026-01-01T10:01:20Z'),
    created_at: new Date('2026-01-01T10:00:20Z'),
    ...overrides,
  });
}

/**
 * Inserts a project.
 * @param database The test database.
 * @param slug The project's slug.
 * @returns The project id.
 */
export async function seedProject(database: Database, slug: string): Promise<string> {
  const row = await database
    .insertInto('projects')
    .values({ slug, name: slug, path: `projects/${slug}`, config_digest: 'digest' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/** The columns a seeded run may set besides its project. */
export type RunColumns = Partial<
  Pick<
    RunsTable,
    | 'title'
    | 'ticket'
    | 'requested_by'
    | 'waiting_on'
    | 'wake_at'
    | 'park_reason'
    | 'started_at'
    | 'trigger_key'
    | 'failure'
    | 'finished_at'
    | 'input'
    | 'wait_signal'
    | 'retry_of'
    | 'retry_from_stage'
    | 'settings'
    | 'workflow'
  > & {
    readonly status: z.output<typeof runRow>['status'];
    readonly created_at: Date;
  }
>;

/**
 * Inserts a run of a project.
 * @param database The test database.
 * @param project The project id.
 * @param columns The columns that differ from a pending run.
 * @returns The run id.
 */
export async function seedRun(
  database: Database,
  project: string,
  columns: RunColumns = {},
): Promise<string> {
  const row = await database
    .insertInto('runs')
    .values({
      project_id: project,
      workflow: 'card.flow',
      workflow_fingerprint: 'fingerprint',
      release: 'release',
      trigger_key: crypto.randomUUID(),
      title: 'A run',
      budget_micro_usd: 5_000_000,
      deadline_at: new Date(Date.now() + 86_400_000),
      settings: jsonb({}),
      input: jsonb({}),
      ...columns,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Inserts a step of a run.
 * @param database The test database.
 * @param run The run id.
 * @param columns The step's name, order and stage, and the columns that differ from a pending agent step.
 * @returns The step id.
 */
export async function seedStep(
  database: Database,
  run: string,
  columns: Pick<StepsTable, 'name' | 'seq' | 'stage'> &
    Partial<Pick<StepsTable, 'kind' | 'display' | 'started_at' | 'finished_at' | 'output'>> & {
      readonly status?: z.output<typeof stepRow>['status'];
      readonly iteration?: number;
    },
): Promise<string> {
  const row = await database
    .insertInto('steps')
    .values({ run_id: run, kind: 'agent', display: 'model', max_attempts: 3, ...columns })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Opens a database on a port nothing listens on, so every query fails to connect.
 * @returns The database; destroy it after the test.
 */
export function unreachableDatabase(): Database {
  const url = parseDatabaseURL('postgres://edgar:edgar@127.0.0.1:1/edgar', 'test URL');
  if (!url.ok) throw new Error('the unreachable test URL does not parse');
  return createDatabase({ ...defaultSessionLimits, url: url.value, poolSize: 1 });
}

/** A connection the memory store holds, by the hex SHA-256 of its tokens. */
interface HeldConnection {
  readonly memberId: string;
  readonly clientId: string;
  readonly access: 'read' | 'write';
  accessHash: string;
  refreshHash: string;
  revoked: boolean;
}

/**
 * Builds an OAuth store in memory, for tests that need no database: it keeps codes until they are taken once, and rotates a live connection's tokens by its refresh token.
 * @returns The store, and the connections it holds.
 */
export function memoryGrantStore() {
  const clients = new Map<string, { name: string; redirectUris: readonly string[] }>();
  const codes = new Map<string, Omit<AllowedCode, 'clientName'>>();
  const connections: HeldConnection[] = [];
  const store: GrantStore = {
    register: async (name, redirectUris) => {
      const id = `0195f0a0-0000-7000-8000-${String(clients.size + 1).padStart(12, '0')}`;
      clients.set(id, { name, redirectUris });
      return ok(id);
    },
    client: async (id) => {
      const found = clients.get(id);
      return ok(found === undefined ? undefined : { id, ...found });
    },
    keep: async (hash, code) => {
      codes.set(hash.toString('hex'), code);
      return ok(undefined);
    },
    take: async (hash) => {
      const code = codes.get(hash.toString('hex'));
      codes.delete(hash.toString('hex'));
      const name = clients.get(code?.clientId ?? '')?.name ?? '';
      return ok(code === undefined ? undefined : { ...code, clientName: name });
    },
    connect: async (code, minted) => {
      const { memberId: member, clientId, access } = code;
      const accessHash = minted.accessHash.toString('hex');
      const refreshHash = minted.refreshHash.toString('hex');
      connections.push({
        memberId: member,
        clientId,
        access,
        accessHash,
        refreshHash,
        revoked: false,
      });
      return ok(undefined);
    },
    rotate: async (refreshHash, clientId, minted) => {
      const held = connections.find(
        (connection) =>
          connection.refreshHash === refreshHash.toString('hex') &&
          connection.clientId === clientId &&
          !connection.revoked,
      );
      if (held === undefined) return ok(undefined);
      held.accessHash = minted.accessHash.toString('hex');
      held.refreshHash = minted.refreshHash.toString('hex');
      return ok(held.access);
    },
    revoke: async (hash, clientId) => {
      const text = hash.toString('hex');
      for (const held of connections)
        if (held.clientId === clientId && [held.accessHash, held.refreshHash].includes(text))
          held.revoked = true;
      return ok(undefined);
    },
  };
  return { store, connections };
}
