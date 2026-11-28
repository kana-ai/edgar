import { sql, type Kysely } from 'kysely';

/**
 * Prices claude-fable-5-2, the bouncer's model, at Anthropic's standard rate; without a price the model proxy refused the bouncer's first call, so every run stopped right after review.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    INSERT INTO prices (model, effective_at, input_micro_usd_per_mtok, cache_read_micro_usd_per_mtok,
                        cache_write_micro_usd_per_mtok, output_micro_usd_per_mtok, source)
    VALUES
      ('claude-fable-5-2', '2026-11-28T00:00:00Z', 8000000, 200000, 10000000, 40000000,
       'https://platform.claude.com/docs/en/about-claude/pricing')`.execute(database);
}

/**
 * Leaves the claude-fable-5-2 price in place: prices are an append-only ledger whose trigger refuses a delete, and 0007's down drops the whole table.
 * @returns Nothing.
 */
export async function down(): Promise<void> {
  await Promise.resolve();
}
