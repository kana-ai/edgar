import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWorkspace } from '../../src/workspace/load';

const folders: string[] = [];

afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

/**
 * Makes a temporary workspace of two projects that both read the mount cards.
 * @param routing The root [routing] section's text, or undefined for none.
 * @returns The workspace root.
 */
async function sharedWorkspace(routing?: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'edgar-workspace-test-'));
  folders.push(root);
  const section = routing === undefined ? '' : `[routing]\n${routing}\n`;
  await Bun.write(
    join(root, 'edgar.toml'),
    `[workspace]\nname = "acme"\nprojects = ["api", "web"]\n${section}`,
  );
  for (const name of ['api', 'web'])
    await Bun.write(
      join(root, 'projects', name, 'edgar.toml'),
      `[project]\nname = "${name}"\n[[repositories]]\nurl = "https://example.com/${name}"\n[[feeders]]\nmount = "cards"\nworkflow = "card.to-pr"\n`,
    );
  return root;
}

describe('loadWorkspace', () => {
  test('refuses a shared feeder mount without [routing], and loads it with one', async () => {
    expect(await loadWorkspace(await sharedWorkspace())).toMatchObject({
      ok: false,
      error: [{ code: 'error_routing_missing' }],
    });
    expect(await loadWorkspace(await sharedWorkspace('default_project = "api"'))).toMatchObject({
      ok: true,
      value: { file: { routing: { default_project: 'api' } } },
    });
  });
});
