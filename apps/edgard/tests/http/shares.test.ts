import { describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import type { FindShare } from '../../src/handlers/shares';
import { publicShares } from '../../src/http/shares';
import { createLimiter } from '../../src/http/rate';

const token = 'a'.repeat(32);

const find: FindShare = async (asked) =>
  ok(
    asked === token
      ? {
          title: '<b>Notes</b>',
          text: '# <b>Notes</b>\n\n- fixed',
          createdAt: new Date('2026-12-01T10:00:00Z'),
        }
      : undefined,
  );

/**
 * Builds the public shares endpoint with a limit of a few requests.
 * @param limit The requests allowed per address.
 * @returns The endpoint.
 */
function endpoint(limit = 10) {
  return publicShares({ find, limiter: createLimiter({ limit, windowMs: 60_000, now: () => 0 }) });
}

describe('publicShares', () => {
  test('shows a shared text as a page that runs no script and is never cached', async () => {
    const response = await endpoint()(new Request(`http://localhost/pub/x/${token}`), '1.2.3.4');
    const page = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('content-security-policy')).toStartWith("default-src 'none'");
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(page.match(/<h1>&lt;b&gt;Notes&lt;\/b&gt;<\/h1>/g)).toHaveLength(1);
    expect(page).toContain('<ul><li>fixed</li></ul>');
    expect(page).toContain('2026-12-01');
    expect(page).not.toContain('<b>');
  });

  test('answers 404 for a token it does not find', async () => {
    const response = await endpoint()(
      new Request(`http://localhost/pub/x/${'b'.repeat(32)}`),
      '1.2.3.4',
    );
    expect(response.status).toBe(404);
  });

  test('answers 429 past the limit of one address', async () => {
    const serve = endpoint(1);
    await serve(new Request(`http://localhost/pub/x/${token}`), '1.2.3.4');
    const over = await serve(new Request(`http://localhost/pub/x/${token}`), '1.2.3.4');
    expect(over.status).toBe(429);
  });
});
