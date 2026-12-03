import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { code } from '../../src/commands/code';
import { exitCodes, type Output } from '../../src/commands/terminal';

let root = '';
let elsewhere = '';

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'edgar-cli-code-root-'));
  elsewhere = await mkdtemp(join(tmpdir(), 'edgar-cli-code-cwd-'));
  await mkdir(join(root, 'src'));
  await writeFile(
    join(root, 'src', 'cart.ts'),
    ['export class Cart {', '  total(): number {', '    return 0;', '  }', '}', ''].join('\n'),
  );
  await writeFile(join(root, 'notes.md'), '# Notes\none\ntwo\n');
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(elsewhere, { recursive: true, force: true });
});

/**
 * Runs `edgar code` from a folder other than the root and collects what it writes.
 * @param argv The words after `code`.
 * @returns The exit code and the lines written to each stream.
 */
async function run(
  argv: readonly string[],
): Promise<{ readonly exit: number; readonly printed: string; readonly failed: string }> {
  const printed: string[] = [];
  const failed: string[] = [];
  const output: Output = {
    print: (line) => {
      printed.push(line);
    },
    fail: (line) => {
      failed.push(line);
    },
  };
  const exit = await code(argv, elsewhere, output);
  return { exit, printed: printed.join('\n'), failed: failed.join('\n') };
}

describe('edgar code', () => {
  test('outline reads the file under --root, not the current folder, and names it relative to the root', async () => {
    expect(await run(['outline', 'src/cart.ts', '--root', root])).toEqual({
      exit: exitCodes.ok,
      printed: 'src/cart.ts  5 lines\n1-5  class  Cart\n  2-4  method  Cart.total',
      failed: '',
    });
  });

  test('without --root, the current folder is the root', async () => {
    expect((await run(['outline', 'src/cart.ts'])).exit).toBe(exitCodes.failed);
  });

  test('symbol prints the member whole with line numbers', async () => {
    expect((await run(['symbol', 'src/cart.ts', 'Cart.total', '--root', root])).printed).toBe(
      'src/cart.ts:2-4  method  Cart.total\n2    total(): number {\n3      return 0;\n4    }',
    );
  });

  test('symbol fails for a name the file does not have', async () => {
    expect((await run(['symbol', 'src/cart.ts', 'Basket', '--root', root])).exit).toBe(
      exitCodes.failed,
    );
  });

  test('lines prints several ranges of any text file in one call', async () => {
    expect((await run(['lines', 'notes.md', '1', '3-9', '--root', root])).printed).toBe(
      'notes.md:1-1\n1  # Notes\n\nnotes.md:3-3\n3  two',
    );
  });

  test('outline refuses an unsupported language with one line', async () => {
    const result = await run(['outline', 'notes.md', '--root', root]);
    expect(result.exit).toBe(exitCodes.failed);
    expect(result.failed.split('\n')).toHaveLength(1);
  });

  test('a file outside the root fails with one line and prints nothing', async () => {
    const result = await run(['lines', join(elsewhere, '..'), '1', '--root', root]);
    expect(result).toMatchObject({ exit: exitCodes.failed, printed: '' });
    expect(result.failed.split('\n')).toHaveLength(1);
  });

  test('a missing word or an unknown action prints the usage', async () => {
    for (const argv of [
      [],
      ['outline'],
      ['symbol', 'a.ts'],
      ['lines', 'a.ts'],
      ['grep', 'a.ts'],
      ['outline', 'a.ts', '--nope'],
    ])
      expect((await run(argv)).exit).toBe(exitCodes.usage);
  });
});
