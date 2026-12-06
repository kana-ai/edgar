import { describe, expect, test } from 'bun:test';
import { err, ok, upstreamId, type ProviderError, type Result, type Silence } from '@edgar/core';
import { refusedWrite } from '../../src/client/mapping';
import type { Answer } from '../../src/client/rest';
import type { Session } from '../../src/client/token';
import { aikidoFeeder, pageSize } from '../../src/feeder/poll';
import { ignoreFinding, ignorePages } from '../../src/feeder/silence';

const signal = new AbortController().signal;
const app = 'https://app.aikido.dev';

const decided: Silence = {
  upstreamId: upstreamId.parse('24'),
  note: 'The test fixtures are never deployed, so this finding is accepted.',
  reason: 'accepted',
  decidedAt: '2026-11-20T10:00:00.000Z',
};

/** A first detection after the decision, in Aikido's seconds. */
const later = Date.parse('2026-11-20T10:05:00.000Z') / 1000;

/**
 * Builds one issue of Aikido's documented export, with fake ids and names.
 * @param extra Fields to override.
 * @returns The issue as Aikido sends it.
 */
function issue(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1001,
    group_id: 24,
    attack_surface: 'backend',
    status: 'open',
    severity: 'high',
    severity_score: 70,
    type: 'open_source',
    rule: null,
    affected_package: 'lodash',
    affected_file: 'package-lock.json',
    cve_id: 'CVE-2026-12345',
    first_detected_at: 1795000000,
    actionable_at: 1795000000,
    code_repo_name: 'acme/web',
    start_line: null,
    installed_version: '4.17.20',
    patched_versions: ['4.17.21'],
    ...extra,
  };
}

/**
 * Builds a session that answers reads with the given pages and writes with the given results, and records both.
 * @param pages The read answers, in order.
 * @param writes The write results, in order; a write with none left is accepted.
 * @returns The feed context and what it was asked.
 */
function sessionOf(pages: readonly unknown[], writes: readonly Result<void, ProviderError>[] = []) {
  const reads: string[] = [];
  const puts: { readonly path: string; readonly body: unknown }[] = [];
  const pageQueue = [...pages];
  const writeQueue = [...writes];
  const answer = (json: unknown): Answer => ({ json, headers: new Headers(), bytes: 0 });
  const session: Session = {
    get: async (_call, path, query) => {
      reads.push(`${path}?${query.toString()}`);
      return ok(answer(pageQueue.shift()));
    },
    put: async (_call, path, body) => {
      puts.push({ path, body });
      const next = writeQueue.shift() ?? ok(undefined);
      return next.ok ? ok(answer({ status: 'ok' })) : next;
    },
  };
  return { context: { session, app, now: Date.now }, reads, puts };
}

describe('ignoreFinding', () => {
  test("reads the group's open issues, then ignores the group with the person's words as the reason", async () => {
    const { context, reads, puts } = sessionOf([[issue(), issue({ id: 1002 })]]);
    expect(await ignoreFinding(context, decided, signal)).toEqual(ok(undefined));
    expect(reads).toEqual([
      `/api/public/v1/issues/export?format=json&filter_status=open&filter_issue_group_id=24&per_page=${pageSize}&page=0`,
    ]);
    expect(puts).toEqual([
      { path: '/api/public/v1/issues/groups/24/ignore', body: { reason: decided.note } },
    ]);
  });

  test('leaves a group with no open issue as it is', async () => {
    const { context, puts } = sessionOf([[]]);
    expect(await ignoreFinding(context, decided, signal)).toEqual(ok(undefined));
    expect(puts).toEqual([]);
  });

  test('leaves a group open when one of its issues was first found after the person decided', async () => {
    const { context, puts } = sessionOf([[issue(), issue({ id: 1002, first_detected_at: later })]]);
    expect(await ignoreFinding(context, decided, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_aikido_group_changed', retry: 'permanent', progress: 'not_sent' },
    });
    expect(puts).toEqual([]);
  });

  test("ignores, for a project's item, only that project's issues found before the person decided, one by one", async () => {
    const { context, puts } = sessionOf([
      [
        issue({ id: 1001 }),
        issue({ id: 1002, code_repo_name: 'acme/api' }),
        issue({ id: 1003, first_detected_at: later }),
        issue({ id: 1004, code_repo_name: null }),
        issue({
          id: 1005,
          code_repo_name: null,
          container_repo_name: 'registry.example.com/acme/web:1.2',
        }),
      ],
    ]);
    const split = { ...decided, upstreamId: upstreamId.parse('24:web') };
    expect(await ignoreFinding(context, split, signal)).toEqual(ok(undefined));
    expect(puts).toEqual([
      { path: '/api/public/v1/issues/1001/ignore', body: { reason: decided.note } },
      { path: '/api/public/v1/issues/1005/ignore', body: { reason: decided.note } },
    ]);
  });

  test('stops at the first write Aikido refuses and returns its failure', async () => {
    const refused = refusedWrite({ operation: 'issues.ignore', target: '1001' });
    const { context, puts } = sessionOf(
      [[issue({ id: 1001 }), issue({ id: 1005 })]],
      [err(refused)],
    );
    const split = { ...decided, upstreamId: upstreamId.parse('24:web') };
    expect(await ignoreFinding(context, split, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_aikido_write_refused' },
    });
    expect(puts).toHaveLength(1);
  });

  test('refuses an id that is not an Aikido item, without a call', async () => {
    const { context, reads } = sessionOf([]);
    const other = { ...decided, upstreamId: upstreamId.parse('acme/web#12') };
    expect(await ignoreFinding(context, other, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_aikido_item_unknown', progress: 'not_sent' },
    });
    expect(reads).toEqual([]);
  });

  test('refuses a group with more open issues than it reads, before it writes any', async () => {
    const full = Array.from({ length: pageSize }, (_, at) => issue({ id: 2000 + at }));
    const { context, puts } = sessionOf(Array.from({ length: ignorePages }, () => full));
    expect(await ignoreFinding(context, decided, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_aikido_group_too_large', progress: 'not_sent' },
    });
    expect(puts).toEqual([]);
  });

  test('maps an issue that does not parse to a bad answer, before it writes any', async () => {
    const { context, puts } = sessionOf([[issue(), { id: 'x' }]]);
    expect(await ignoreFinding(context, decided, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_aikido_bad_answer' },
    });
    expect(puts).toEqual([]);
  });

  test('is offered only by a mount that sets upstream', () => {
    const { context } = sessionOf([]);
    expect(aikidoFeeder(context).silence).toBeUndefined();
    expect(aikidoFeeder({ ...context, upstream: true }).silence).toBeFunction();
  });

  test("takes Edgar's own close only for a finding it proved wrong or unused, never a risk to accept", () => {
    const { context } = sessionOf([]);
    expect(aikidoFeeder(context).closesOnProof).toBeUndefined();
    expect(aikidoFeeder({ ...context, upstream: true }).closesOnProof).toEqual([
      'inaccurate',
      'unused',
    ]);
  });
});
