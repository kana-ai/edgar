import { describe, expect, it } from 'bun:test';
import { inspectTools } from '../../src/commands/inspect';

describe('edgar inspect tools', () => {
  it('prints exactly the committed tool schema snapshot', async () => {
    const lines: string[] = [];
    const code = inspectTools({
      print: (line) => {
        lines.push(line);
      },
      fail: () => undefined,
    });
    const snapshot: unknown = await Bun.file(
      new URL('../schema/tools.snapshot.json', import.meta.url),
    ).json();
    expect(code).toBe(0);
    expect(JSON.parse(lines.join('\n'))).toEqual(snapshot);
  });
});
