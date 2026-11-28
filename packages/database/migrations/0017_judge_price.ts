import { sql, type Kysely } from 'kysely';

/**
 * Prices claude-haiku-5-5, the model of the automatic reviewer that clears an agent's shell commands, at Anthropic's standard rate for prompts up to 100,000 tokens; without a price the model proxy refused every review, so every reviewed command was denied.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    INSERT INTO prices (model, effective_at, input_micro_usd_per_mtok, cache_read_micro_usd_per_mtok,
                        cache_write_micro_usd_per_mtok, output_micro_usd_per_mtok, source)
    VALUES
      ('claude-haiku-5-5', '2026-11-28T00:00:00Z', 100000, 10000, 125000, 500000,
       'https://platform.claude.com/docs/en/about-claude/pricing')`.execute(database);
}

/**
 * Leaves the claude-haiku-5-5 price in place: prices are an append-only ledger whose trigger refuses a delete, and 0007's down drops the whole table.
 * @returns Nothing.
 */
export async function down(): Promise<void> {
  await Promise.resolve();
}
