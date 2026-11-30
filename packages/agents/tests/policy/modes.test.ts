import { describe, expect, test } from 'bun:test';
import { effectiveTools, resolveModes } from '../../src/policy/modes';

const builtIn = {
  interactive: ['fs.edit', 'fs.read', 'fs.search', 'memory.capture', 'memory.recall', 'shell'],
  feeder_team: ['fs.edit', 'fs.read', 'fs.search', 'logs.read', 'memory.recall', 'shell'],
  feeder_outside: ['fs.read', 'fs.search', 'memory.recall'],
  reviewer: ['fs.read', 'fs.search', 'shell.readonly'],
  bouncer: ['fs.read', 'fs.search', 'shell.scratch'],
  investigate: ['logs.read', 'memory.recall'],
} as const;

describe('resolveModes', () => {
  test('gives the six built-in modes, each sorted, when the workspace sets none', () => {
    expect(resolveModes({})).toEqual({ ok: true, value: builtIn });
  });

  test('lets the workspace change a built-in mode and add its own, each tool sorted and once', () => {
    const modes = resolveModes({
      reviewer: ['shell.readonly', 'fs.read', 'fs.read'],
      triage: ['memory.recall', 'fs.read'],
      feeder_outside: ['fs.read'],
    });
    expect(modes).toEqual({
      ok: true,
      value: {
        ...builtIn,
        reviewer: ['fs.read', 'shell.readonly'],
        triage: ['fs.read', 'memory.recall'],
        feeder_outside: ['fs.read'],
      },
    });
  });

  test("refuses a tool beyond reading in the outside author's mode, and a tool it does not know", () => {
    const codes = [
      resolveModes({ feeder_outside: ['fs.read', 'shell'] }),
      resolveModes({ feeder_outside: ['logs.read'] }),
      resolveModes({ triage: ['fs.read', 'fs.delete'] }),
    ].map((modes) => (modes.ok ? 'ok' : modes.error.code));
    expect(codes).toEqual([
      'error_mode_outside_write',
      'error_mode_outside_write',
      'error_mode_tool_unknown',
    ]);
  });
});

describe('effectiveTools', () => {
  test("is the agent's tools that the mode allows, sorted and once", () => {
    const modes = resolveModes({ triage: ['fs.read', 'memory.recall'] });
    if (!modes.ok) throw new Error('the modes did not resolve');
    const { feeder_outside, interactive, investigate, triage } = modes.value;
    expect([
      effectiveTools(['shell', 'fs.edit', 'fs.read', 'fs.read'], feeder_outside),
      effectiveTools([], interactive),
      effectiveTools(['logs.read', 'fs.edit', 'shell'], investigate),
      effectiveTools(['shell', 'memory.recall', 'fs.read'], triage ?? []),
    ]).toEqual([['fs.read'], [], ['logs.read'], ['fs.read', 'memory.recall']]);
  });

  test("lets a team run read the project's logs, and never an outside author's run", () => {
    const modes = resolveModes({});
    if (!modes.ok) throw new Error('the modes did not resolve');
    expect([
      effectiveTools(['fs.read', 'logs.read'], modes.value.feeder_team),
      effectiveTools(['fs.read', 'logs.read'], modes.value.feeder_outside),
    ]).toEqual([['fs.read', 'logs.read'], ['fs.read']]);
  });
});
