import { describe, expect, test } from 'bun:test';
import { formatReport } from '../../src/report/format';

describe('formatReport', () => {
  test('prints the fix and the code under a failing line, so the code can be looked up', () => {
    const text = formatReport({
      root: '/w',
      ok: false,
      checks: [
        { name: 'db', status: 'pass', detail: 'Postgres 18' },
        {
          name: 'prices',
          status: 'fail',
          detail: 'A table is missing.',
          fix: 'Run the migrations.',
          code: 'error_database_schema_mismatch',
        },
      ],
    });
    expect(text.split('\n')).toEqual([
      'Edgar doctor: /w',
      '',
      '  pass  db      Postgres 18',
      '  FAIL  prices  A table is missing.',
      '                fix: Run the migrations.',
      '                code: error_database_schema_mismatch',
      '',
      '1 check failed.',
    ]);
  });
});
