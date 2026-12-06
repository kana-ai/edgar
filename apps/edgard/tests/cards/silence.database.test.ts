import { afterAll, describe, expect, test } from 'bun:test';
import type { SilenceRequest } from '@edgar/extension-workflows';
import { ok, runId as runIdSchema, upstreamId, type RunId, type SilenceReason } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { silenceSubscriber } from '@edgar/engine';
import { closingOf, silenceOf } from '../../src/cards/silence';
import { seedProject, seedRun } from '../handlers/seed';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

const chat = {
  mount: 'ui',
  upstreamId: upstreamId.parse('0195f0a0-0000-7000-8000-0000000000e1'),
  url: '/chat?thread=0195f0a0-0000-7000-8000-0000000000e1',
};

const decidedAt = new Date('2026-11-20T10:00:00Z');

/**
 * Seeds a project with a Dependabot feed on a mount, an alert's run from it and a chat run about that run.
 * @param slug The project's slug.
 * @returns The alert's run and the chat run.
 */
async function seeded(slug: string): Promise<{ readonly alert: RunId; readonly asking: RunId }> {
  const project = await seedProject(fresh.database, slug);
  await fresh.database
    .insertInto('feeds')
    .values({
      project_id: project,
      extension: 'github-alerts',
      name: 'dependabot',
      settings: jsonb({}),
      poll_seconds: 60,
    })
    .execute();
  const ticket = 'acme/api/dependabot/7';
  const alert = await seedRun(fresh.database, project, { ticket });
  const asking = await seedRun(fresh.database, project, { ticket });
  await fresh.database
    .updateTable('runs')
    .set({ settings: jsonb({ mode: 'feeder_team', feed: 'dependabot', tracker: 'none' }) })
    .where('id', '=', alert)
    .execute();
  return { alert: runIdSchema.parse(alert), asking: runIdSchema.parse(asking) };
}

/**
 * Asks the port to close a finding from a run, and reads what the outbox then holds for that run.
 * @param mounts The mounts whose feeder can close findings.
 * @param run The run that asks.
 * @param request What it asks.
 * @returns What the port answered and the outbox rows.
 */
async function asked(mounts: ReadonlySet<string>, run: RunId, request: SilenceRequest) {
  const owed = await transaction(fresh.database, async (open) =>
    ok(await silenceOf(mounts)({ runId: run, step: 'answered', transaction: open }, request)),
  );
  const rows = await fresh.database
    .selectFrom('outbox')
    .select(['subscriber', 'dedupe_key', 'payload', 'max_attempts'])
    .where('run_id', '=', run)
    .execute();
  return { owed, rows };
}

const words = {
  note: 'We accept this: the tool only runs in tests.',
  reason: 'accepted',
  at: decidedAt,
} as const;

describe('the silence port', () => {
  test("owes the item of the run a chat message is about to the mount of that run's feed, once per comment", async () => {
    const { alert, asking } = await seeded('silenced');
    const request = { key: 'silence:ui:m-1', about: alert, item: chat, ...words };
    const first = await asked(new Set(['github-alerts']), asking, request);
    const again = await asked(new Set(['github-alerts']), asking, request);
    expect(first.owed).toEqual({ ok: true, value: true });
    expect(again.rows).toEqual([
      {
        subscriber: silenceSubscriber,
        dedupe_key: 'silence:ui:m-1',
        payload: {
          mount: 'github-alerts',
          upstreamId: 'acme/api/dependabot/7',
          note: words.note,
          reason: 'accepted',
          decidedAt: '2026-11-20T10:00:00.000Z',
        },
        max_attempts: 10,
      },
    ]);
  });

  test('owes the card a comment was made on when it is about no run', async () => {
    const { asking } = await seeded('carded');
    const item = {
      mount: 'github-alerts',
      upstreamId: upstreamId.parse('acme/api/dependabot/9'),
      url: 'https://example.com',
    };
    const { owed, rows } = await asked(new Set(['github-alerts']), asking, {
      key: 'silence:c-1',
      about: undefined,
      item,
      ...words,
    });
    expect(owed).toEqual({ ok: true, value: true });
    expect(rows.map((row) => row.payload)).toMatchObject([{ upstreamId: 'acme/api/dependabot/9' }]);
  });

  test('owes with the close the stable keys of what the item holds, read from the run it started', async () => {
    const { alert, asking } = await seeded('kept');
    const findings = ['acme/api|GHSA-aaaa-bbbb-cccc|package.json'];
    await fresh.database
      .updateTable('runs')
      .set({ input: jsonb({ item: { findings } }) })
      .where('id', '=', alert)
      .execute();
    const item = {
      mount: 'github-alerts',
      upstreamId: upstreamId.parse('acme/api/dependabot/7'),
      url: 'https://example.com',
    };
    const chatted = await asked(new Set(['github-alerts']), asking, {
      key: 'silence:ui:m-2',
      about: alert,
      item: chat,
      ...words,
    });
    const commented = await asked(new Set(['github-alerts']), asking, {
      key: 'silence:c-2',
      about: undefined,
      item,
      ...words,
    });
    expect(chatted.rows.map((row) => row.payload)).toMatchObject([{ findings }]);
    expect(commented.rows.map((row) => row.payload)).toMatchObject([{ findings }, { findings }]);
  });

  test.each([
    ['a mount that cannot close findings', new Set<string>(), 'alert'],
    ['a chat question about no run', new Set(['github-alerts']), 'none'],
    ['a run of another project', new Set(['github-alerts']), 'other'],
  ] as const)('owes nothing for %s', async (_name, mounts, about) => {
    const { alert, asking } = await seeded(`unsilenced-${about}-${mounts.size}`);
    const other = await seeded(`other-${about}-${mounts.size}`);
    const target = about === 'alert' ? alert : about === 'other' ? other.alert : undefined;
    const { owed, rows } = await asked(mounts, asking, {
      key: 'silence:ui:m-9',
      about: target,
      item: chat,
      ...words,
    });
    expect(owed).toEqual({ ok: true, value: false });
    expect(rows).toEqual([]);
  });
});

/**
 * Asks whether a run's own item can be closed, then closes it twice, and reads what the outbox then holds for that run.
 * @param mounts The mounts whose feeder can close findings.
 * @param run The run.
 * @param reason Why Edgar closes it.
 * @param reasons The reasons each mount's scanner takes a close Edgar decides itself; by default a wrong or unused finding on each.
 * @returns What the ports answered and the outbox rows.
 */
async function closedTwice(
  mounts: ReadonlySet<string>,
  run: RunId,
  reason: SilenceReason = 'inaccurate',
  reasons: ReadonlyMap<string, ReadonlySet<SilenceReason>> = new Map(
    [...mounts].map((mount) => [mount, new Set<SilenceReason>(['inaccurate', 'unused'])]),
  ),
) {
  const ports = closingOf(mounts, reasons);
  const answers = await transaction(fresh.database, async (open) => {
    const context = { runId: run, step: 'asked', transaction: open };
    const decision = { note: words.note, reason };
    const closable = await ports.closable(context, reason);
    return ok([
      closable,
      await ports.close(context, decision),
      await ports.close(context, decision),
    ]);
  });
  const rows = await fresh.database
    .selectFrom('outbox')
    .select(['dedupe_key', 'payload'])
    .where('run_id', '=', run)
    .execute();
  return { answers, rows };
}

describe("closing a run's own item", () => {
  test('owes it once, to the mount it came from, with the stable keys of its findings, as it was when the run started', async () => {
    const { alert } = await seeded('closing');
    await fresh.database
      .updateTable('runs')
      .set({
        input: jsonb({ item: { findings: ['scan/1', 'scan/2'] } }),
        created_at: new Date('2026-11-18T08:00:00Z'),
      })
      .where('id', '=', alert)
      .execute();
    const { answers, rows } = await closedTwice(new Set(['github-alerts']), alert);
    expect(answers).toEqual({ ok: true, value: [true, true, true] });
    expect(rows).toEqual([
      {
        dedupe_key: `silence:${alert}:acme/api/dependabot/7`,
        payload: {
          mount: 'github-alerts',
          upstreamId: 'acme/api/dependabot/7',
          note: words.note,
          reason: 'inaccurate',
          decidedAt: '2026-11-18T08:00:00.000Z',
          findings: ['scan/1', 'scan/2'],
        },
      },
    ]);
  });

  test('owes one close for its own item and one for each other finding its batch carries, each once, keyed by the run and the item', async () => {
    const { alert } = await seeded('batched');
    const riders = ['acme/api/dependabot/8', 'acme/api/dependabot/9', 'acme/api/dependabot/10'];
    await fresh.database
      .updateTable('runs')
      .set({
        input: jsonb({
          item: { findings: ['scan/7'] },
          riders: riders.map((id, index) => ({ upstreamId: id, findings: [`scan/${index + 8}`] })),
        }),
        created_at: new Date('2026-11-18T08:00:00Z'),
      })
      .where('id', '=', alert)
      .execute();
    const { answers, rows } = await closedTwice(new Set(['github-alerts']), alert);
    expect(answers).toEqual({ ok: true, value: [true, true, true] });
    const owed = rows
      .map((row) => ({ key: row.dedupe_key, payload: row.payload }))
      .toSorted((left, right) => left.key.localeCompare(right.key));
    const items = ['acme/api/dependabot/7', ...riders].toSorted((left, right) =>
      `silence:${alert}:${left}`.localeCompare(`silence:${alert}:${right}`),
    );
    expect(owed).toEqual(
      items.map((id) => ({
        key: `silence:${alert}:${id}`,
        payload: {
          mount: 'github-alerts',
          upstreamId: id,
          note: words.note,
          reason: 'inaccurate',
          decidedAt: '2026-11-18T08:00:00.000Z',
          findings: [`scan/${id.split('/').at(-1) ?? ''}`],
        },
      })),
    );
  });

  test("offers Edgar's own close only for a reason the mount's scanner takes on proof, and still owes a person's close for any reason", async () => {
    const { alert } = await seeded('reasons');
    const mounts = new Set(['github-alerts']);
    const person = await closedTwice(mounts, alert, 'accepted');
    expect(person.answers).toEqual({ ok: true, value: [false, true, true] });
    expect(person.rows).toMatchObject([{ payload: { reason: 'accepted' } }]);
    const { alert: other } = await seeded('no-reasons');
    const none = await closedTwice(mounts, other, 'inaccurate', new Map());
    expect(none.answers).toEqual({ ok: true, value: [false, true, true] });
  });

  test('owes only the items a close names, so a batch closes only the findings Edgar proved', async () => {
    const { alert } = await seeded('only');
    const riders = ['acme/api/dependabot/8', 'acme/api/dependabot/9'];
    await fresh.database
      .updateTable('runs')
      .set({
        input: jsonb({ item: { findings: [] }, riders: riders.map((id) => ({ upstreamId: id })) }),
      })
      .where('id', '=', alert)
      .execute();
    const ports = closingOf(new Set(['github-alerts']), new Map());
    const only = [upstreamId.parse('acme/api/dependabot/9')];
    await transaction(fresh.database, async (open) => {
      const context = { runId: alert, step: 'asked', transaction: open };
      return ok(await ports.close(context, { note: words.note, reason: 'unused', only }));
    });
    const rows = await fresh.database
      .selectFrom('outbox')
      .select('dedupe_key')
      .where('run_id', '=', alert)
      .execute();
    expect(rows.map((row) => row.dedupe_key)).toEqual([`silence:${alert}:acme/api/dependabot/9`]);
  });

  test('is neither offered nor owed when its mount cannot close findings, or the run came from no feed', async () => {
    const { alert, asking } = await seeded('unclosable');
    for (const [mounts, run] of [
      [new Set(['other']), alert],
      [new Set(['github-alerts']), asking],
    ] as const) {
      const { answers, rows } = await closedTwice(mounts, run);
      expect(answers).toEqual({ ok: true, value: [false, false, false] });
      expect(rows).toEqual([]);
    }
  });
});

describe('closing the item of a run moved to a project that reads no feed of its mount', () => {
  test('owes it to the mount of the feed that still owns the run, in the project it came from', async () => {
    const home = await seedProject(fresh.database, 'moved-home');
    const away = await seedProject(fresh.database, 'moved-away');
    await fresh.database
      .insertInto('feeds')
      .values({
        project_id: home,
        extension: 'acme-alerts',
        name: 'alerts',
        settings: jsonb({}),
        poll_seconds: 60,
      })
      .execute();
    const run = await seedRun(fresh.database, away, { ticket: 'acme/api/alert/9' });
    const settings = { mode: 'feeder_team', feed: 'alerts', feed_project: home, tracker: 'none' };
    await fresh.database
      .updateTable('runs')
      .set({ settings: jsonb(settings) })
      .where('id', '=', run)
      .execute();
    const { answers, rows } = await closedTwice(new Set(['acme-alerts']), runIdSchema.parse(run));
    expect(answers).toEqual({ ok: true, value: [true, true, true] });
    expect(rows).toMatchObject([
      { payload: { mount: 'acme-alerts', upstreamId: 'acme/api/alert/9' } },
    ]);
  });
});
