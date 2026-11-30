'use server';

import type { Outcome } from '@edgar/contracts';
import type { CostLine } from '@edgar/ui/screens';
import { requestClient } from '#web/library/api/client';
import { zoneOf } from '#web/library/api/configuration';
import { dayRunsOf } from '#web/library/services/usage';

/**
 * Reads every run that spent on one day, for the day panel on Usage.
 * @param day The day, `YYYY-MM-DD` in the console's zone; the server refuses any other text.
 * @returns The day's runs with their cost, or the server's refusal.
 */
export async function loadUsageDay(day: string): Promise<Outcome<readonly CostLine[]>> {
  const client = await requestClient();
  return dayRunsOf(client, day, zoneOf(process.env), new Date());
}
