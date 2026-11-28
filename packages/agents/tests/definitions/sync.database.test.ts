import { afterAll, describe, expect, test } from 'bun:test';
import { transaction } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { AgentFrontmatter, type AgentDefinition } from '../../src/definitions/agent';
import { syncPermanentAgents } from '../../src/definitions/sync';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

/**
 * Parses an AGENT.md for a test.
 * @param name The agent's name.
 * @param body The instruction text.
 * @returns The definition.
 */
function definition(name: string, body: string): AgentDefinition {
  const frontmatter = AgentFrontmatter.parse({
    name,
    description: 'An agent.',
    runtime: 'codex',
    model: 'gpt-5',
    memory: {},
  });
  return {
    file: `agents/${name}/AGENT.md`,
    frontmatter,
    instructions: body,
    definitionSha256: new Bun.CryptoHasher('sha256').update(`${name}\n${body}`).digest('hex'),
  };
}

/**
 * Syncs definitions in one transaction.
 * @param agents The definitions.
 * @returns The sync result.
 */
async function sync(agents: readonly AgentDefinition[]) {
  return transaction(database, (open) => syncPermanentAgents(open, agents));
}

/**
 * Counts the agent rows by status.
 * @returns The active and retired counts.
 */
async function counts(): Promise<Readonly<Record<string, number>>> {
  const rows = await database.selectFrom('agents').select('status').execute();
  return Object.fromEntries(
    ['active', 'retired'].map((status) => [
      status,
      rows.filter((row) => row.status === status).length,
    ]),
  );
}

describe('syncPermanentAgents', () => {
  test('creates, keeps, replaces and retires permanent agents from their files', async () => {
    const first = await sync([definition('assistant', 'Help.'), definition('triage', 'Sort.')]);
    const again = await sync([definition('assistant', 'Help.'), definition('triage', 'Sort.')]);
    const afterAgain = await counts();
    const changed = await sync([definition('assistant', 'Help more.')]);
    const firstIds = first.ok ? first.value.agents.map((agent) => agent.id) : [];
    expect(first.ok ? first.value.agents.map((agent) => agent.change) : []).toEqual([
      'created',
      'created',
    ]);
    expect(again.ok ? again.value.agents.map((agent) => agent.change) : []).toEqual([
      'unchanged',
      'unchanged',
    ]);
    expect(again.ok ? again.value.agents.map((agent) => agent.id) : []).toEqual(firstIds);
    expect(afterAgain).toEqual({ active: 2, retired: 0 });
    expect(changed).toMatchObject({
      ok: true,
      value: { agents: [{ change: 'replaced' }], retired: ['triage'] },
    });
    expect(changed.ok ? changed.value.agents[0]?.id === firstIds[0] : true).toBe(false);
    expect(await counts()).toEqual({ active: 1, retired: 2 });
  });
});
