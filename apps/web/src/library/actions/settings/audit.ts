'use server';

import type { InputOf, Outcome, OutputOf } from '@edgar/contracts';
import { requestClient } from '#web/library/api/client';

/**
 * Reads one page of the audit log with its filters; only an Admin may.
 * @param query The filters and page, as the page sent them.
 * @returns The page, or the refusal; a query the route does not take is refused as invalid input.
 */
export async function readAudit(query: InputOf<'audit'>): Promise<Outcome<OutputOf<'audit'>>> {
  const client = await requestClient();
  return client.call('audit', query);
}
