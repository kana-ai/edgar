import { describe, expect, test } from 'bun:test';
import type { Check } from '@edgar/doctor';
import { health } from '../../src/http/health';

describe('health', () => {
  test('answers 200 when every check passes', async () => {
    const checks: readonly Check[] = [{ name: 'database', status: 'pass', detail: 'Postgres 18' }];
    const response = await health(() => Promise.resolve(checks));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, failing: [] });
  });

  test('answers 503 naming only the failing checks, never their details', async () => {
    const checks: readonly Check[] = [
      { name: 'workspace', status: 'pass', detail: '/srv/private/path' },
      { name: 'database', status: 'fail', detail: 'refused', fix: 'start it' },
      { name: 'database', status: 'fail', detail: 'too old', fix: 'upgrade' },
    ];
    const response = await health(() => Promise.resolve(checks));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, failing: ['database'] });
  });
});
