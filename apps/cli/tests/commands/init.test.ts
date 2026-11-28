import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { init } from '../../src/commands/init';
import { exitCodes, type Output } from '../../src/commands/terminal';

const folders: string[] = [];

afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

/**
 * Collects what a command writes.
 * @returns The output and the lines written to each stream.
 */
function capture(): {
  readonly output: Output;
  readonly printed: string[];
  readonly failed: string[];
} {
  const printed: string[] = [];
  const failed: string[] = [];
  return {
    output: {
      print: (line) => {
        printed.push(line);
      },
      fail: (line) => {
        failed.push(line);
      },
    },
    printed,
    failed,
  };
}

describe('init', () => {
  test('refuses an unknown preset with the usage exit code', async () => {
    const lines = capture();
    expect(await init({ folder: 'unused', preset: 'nope', force: false }, lines.output)).toBe(
      exitCodes.usage,
    );
    expect(lines.failed).toHaveLength(1);
  });

  test('creates the workspace, then refuses to write over it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'edgar-cli-init-'));
    folders.push(root);
    const created = capture();
    expect(await init({ folder: root, preset: 'starter', force: false }, created.output)).toBe(
      exitCodes.ok,
    );
    expect(created.printed.at(-1)).toBe(
      `Next: fill in .env (it already holds the generated application database password), then run \`edgar doctor ${root}\`.`,
    );
    expect(await init({ folder: root, preset: 'starter', force: false }, capture().output)).toBe(
      exitCodes.failed,
    );
  });
});
