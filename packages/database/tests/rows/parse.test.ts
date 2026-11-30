import { describe, expect, expectTypeOf, test } from 'bun:test';
import type { Selectable } from 'kysely';
import type { z } from 'zod';
import type { Tables } from '../../tables';
import { outboxRow, owedWriteRow } from '../../src/rows/delivery';
import { cursorRow, feedItemRow, feedRow } from '../../src/rows/feeds';
import {
  artifactRow,
  leaseRow,
  runRow,
  signalRow,
  stepEventRow,
  stepRow,
  workerRow,
} from '../../src/rows/engine';
import { parseRow } from '../../src/rows/parse';
import {
  configGenerationRow,
  memberRow,
  projectRow,
  settingsChangeRow,
} from '../../src/rows/workspace';

const at = new Date('2026-11-28T00:00:00.000Z');
const id = '0193a5b0-7c1e-7d3a-9f00-2b6c8e4d1a55';

const run = {
  id,
  project_id: id,
  workflow: 'card-to-pr',
  workflow_fingerprint: 'f'.repeat(64),
  release: 'r1',
  trigger_key: 'card-1',
  title: 'A run',
  ticket: null,
  requested_by: null,
  retry_of: null,
  retry_from_stage: null,
  status: 'pending',
  epoch: 0,
  event_count: 1,
  internal_retries: 0,
  waiting_on: null,
  wait_signal: null,
  wake_at: null,
  ready_at: at,
  cancel_requested_at: null,
  budget_micro_usd: 5_000_000,
  spent_micro_usd: 0,
  deadline_at: at,
  deadline_seconds: null,
  settings: { budget: 5 },
  input: [1, 2],
  failure: null,
  park_reason: null,
  priority: 2,
  created_at: at,
  started_at: null,
  finished_at: null,
  updated_at: at,
};

const { title: _title, ...missingTitle } = run;

describe('parseRow', () => {
  test('parses a good row into branded values', () => {
    expect<unknown>(parseRow(runRow, 'runs', id, run)).toEqual({ ok: true, value: run });
  });

  test.each([
    { name: 'an unknown status', row: { ...run, status: 'lost' }, path: 'status' },
    { name: 'a missing column', row: missingTitle, path: 'title' },
    {
      name: 'an unsafe integer',
      row: { ...run, budget_micro_usd: Number.MAX_SAFE_INTEGER + 1 },
      path: 'budget_micro_usd',
    },
    { name: 'an extra column', row: { ...run, extra: 1 }, path: '(row)' },
  ])('returns error_database_corrupt_row for $name, with the issue', ({ row, path }) => {
    const result = parseRow(runRow, 'runs', id, row);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_database_corrupt_row', table: 'runs', key: id },
    });
    expect(JSON.stringify(result)).toContain(`"${path}:`);
  });

  test('never throws on a value that is not a row', () => {
    expect(parseRow(runRow, 'runs', id, 'not a row')).toMatchObject({
      ok: false,
      error: { code: 'error_database_corrupt_row' },
    });
  });

  test('takes exactly what each table selects', () => {
    expectTypeOf<z.input<typeof projectRow>>().toEqualTypeOf<Selectable<Tables['projects']>>();
    expectTypeOf<z.input<typeof memberRow>>().toEqualTypeOf<Selectable<Tables['members']>>();
    expectTypeOf<z.input<typeof configGenerationRow>>().toEqualTypeOf<
      Selectable<Tables['config_generations']>
    >();
    expectTypeOf<z.input<typeof settingsChangeRow>>().toEqualTypeOf<
      Selectable<Tables['settings_changes']>
    >();
    expectTypeOf<z.input<typeof runRow>>().toEqualTypeOf<Selectable<Tables['runs']>>();
    expectTypeOf<z.input<typeof stepRow>>().toEqualTypeOf<Selectable<Tables['steps']>>();
    expectTypeOf<z.input<typeof stepEventRow>>().toEqualTypeOf<Selectable<Tables['step_events']>>();
    expectTypeOf<z.input<typeof signalRow>>().toEqualTypeOf<Selectable<Tables['signals']>>();
    expectTypeOf<z.input<typeof workerRow>>().toEqualTypeOf<Selectable<Tables['workers']>>();
    expectTypeOf<z.input<typeof leaseRow>>().toEqualTypeOf<Selectable<Tables['leases']>>();
    expectTypeOf<z.input<typeof artifactRow>>().toEqualTypeOf<Selectable<Tables['artifacts']>>();
    expectTypeOf<z.input<typeof outboxRow>>().toEqualTypeOf<Selectable<Tables['outbox']>>();
    expectTypeOf<z.input<typeof owedWriteRow>>().toEqualTypeOf<Selectable<Tables['owed_writes']>>();
    expectTypeOf<z.input<typeof feedRow>>().toEqualTypeOf<Selectable<Tables['feeds']>>();
    expectTypeOf<z.input<typeof cursorRow>>().toEqualTypeOf<Selectable<Tables['cursors']>>();
    expectTypeOf<z.input<typeof feedItemRow>>().toEqualTypeOf<Selectable<Tables['feed_items']>>();
  });
});
