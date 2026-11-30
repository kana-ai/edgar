import { describe, expect, test } from 'bun:test';
import { effectiveTools, modeTools } from '../../src/policy/modes';

describe('modeTools', () => {
  test('pins each sorted tool list', () => {
    expect(modeTools).toEqual({
      interactive: ['fs.edit', 'fs.read', 'fs.search', 'memory.capture', 'memory.recall', 'shell'],
      feeder_team: ['fs.edit', 'fs.read', 'fs.search', 'logs.read', 'memory.recall', 'shell'],
      feeder_outside: ['fs.read', 'fs.search', 'memory.recall'],
      reviewer: ['fs.read', 'fs.search', 'shell.readonly'],
      bouncer: ['fs.read', 'fs.search', 'shell.scratch'],
      investigate: ['logs.read', 'memory.recall'],
    });
    const sorted = Object.values(modeTools).map(
      (tools) => tools.join() === tools.toSorted((left, right) => left.localeCompare(right)).join(),
    );
    expect(sorted.every(Boolean)).toBe(true);
  });

  test("the effective toolset is the agent's tools that the mode allows", () => {
    expect(effectiveTools(['shell', 'fs.edit', 'fs.read', 'fs.read'], 'feeder_outside')).toEqual([
      'fs.read',
    ]);
    expect(effectiveTools([], 'interactive')).toEqual([]);
    expect(effectiveTools(['logs.read', 'fs.edit', 'shell'], 'investigate')).toEqual(['logs.read']);
  });

  test("lets a team run read the project's logs, and never an outside author's run", () => {
    expect(effectiveTools(['fs.read', 'logs.read'], 'feeder_team')).toEqual([
      'fs.read',
      'logs.read',
    ]);
    expect(effectiveTools(['fs.read', 'logs.read'], 'feeder_outside')).toEqual(['fs.read']);
  });
});
