import { sql, type Kysely } from 'kysely';

/**
 * Prices gpt-6.2-sol, the model a reviewer falls back to, at OpenAI's Standard short-context rate, so the model proxy lets a fallback session call and the ledger can cost it.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    INSERT INTO prices (model, effective_at, input_micro_usd_per_mtok, cache_read_micro_usd_per_mtok,
                        cache_write_micro_usd_per_mtok, output_micro_usd_per_mtok, source)
    VALUES
      ('gpt-6.2-sol', '2026-11-29T00:00:00Z', 2000000, 100000, 2500000, 10000000,
       'https://developers.openai.com/api/docs/pricing')`.execute(database);
}

/**
 * Leaves the gpt-6.2-sol price in place: prices are an append-only ledger whose trigger refuses a delete, and 0007's down drops the whole table.
 * @returns Nothing.
 */
export async function down(): Promise<void> {
  await Promise.resolve();
}
