import { describe, expect, test } from 'bun:test';
import { effectiveTools, resolveModes } from '../../src/policy/modes';

const builtIn = {
  interactive: ['fs.edit', 'fs.read', 'fs.search', 'memory.capture', 'memory.recall', 'shell'],
  feeder_team: [
    'fs.edit',
    'fs.read',
    'fs.search',
    'logs.read',
    'memory.recall',
    'shell',
    'shell.readonly',
    'shell.scratch',
  ],
  feeder_outside: ['fs.read', 'fs.search', 'memory.recall'],
  reviewer: ['fs.read', 'fs.search', 'shell.readonly'],
  bouncer: ['fs.read', 'fs.search', 'shell.scratch'],
  investigate: ['logs.read', 'memory.recall'],
} as const;

describe('resolveModes', () => {
  test('gives the six built-in modes, each sorted, when the workspace sets none', () => {
    expect(resolveModes({})).toEqual({ ok: true, value: builtIn });
  });

  test('lets the workspace change a built-in mode, each tool sorted and once', () => {
    const modes = resolveModes({
      reviewer: ['shell.readonly', 'fs.read', 'fs.read'],
      feeder_outside: ['fs.read'],
    });
    expect(modes).toEqual({
      ok: true,
      value: { ...builtIn, reviewer: ['fs.read', 'shell.readonly'], feeder_outside: ['fs.read'] },
    });
  });

  test("refuses a name that is not a run mode, a tool beyond reading in the outside author's mode, and a tool it does not know", () => {
    const codes = [
      resolveModes({ triage: ['fs.read'] }),
      resolveModes({ feeder_outside: ['fs.read', 'shell'] }),
      resolveModes({ feeder_outside: ['logs.read'] }),
      resolveModes({ reviewer: ['fs.read', 'fs.delete'] }),
    ].map((modes) => (modes.ok ? 'ok' : modes.error.code));
    expect(codes).toEqual([
      'error_mode_unknown',
      'error_mode_outside_write',
      'error_mode_outside_write',
      'error_mode_tool_unknown',
    ]);
  });
});

describe('a tool a mount offers', () => {
  test('may be listed by a mode, under its mounted name', () => {
    const modes = resolveModes({ feeder_team: ['vendor-two__find_tag', 'fs.read'] });
    expect(modes.ok ? modes.value.feeder_team : modes).toEqual(['fs.read', 'vendor-two__find_tag']);
  });

  test.each(['a--b__find', 'a-__find', '9__find'])('takes %s, as any mount id may be', (name) => {
    expect(resolveModes({ feeder_team: [name] }).ok).toBe(true);
  });

  test('is refused under a mount id longer than one may be', () => {
    expect(resolveModes({ feeder_team: [`${'m'.repeat(64)}__find`] }).ok).toBe(false);
  });

  test("is never allowed in the outside author's mode", () => {
    const modes = resolveModes({ feeder_outside: ['vendor__find_tag'] });
    expect(modes.ok ? 'ok' : modes.error.code).toBe('error_mode_outside_write');
  });

  test.each(['vendor_find', '__find', 'vendor__', 'Vendor__find', 'vendor__find__more', 'a b__c'])(
    'is refused under the name %s',
    (name) => {
      const modes = resolveModes({ feeder_team: [name] });
      expect(modes.ok ? 'ok' : modes.error.code).toBe('error_mode_tool_unknown');
    },
  );
});

describe('effectiveTools', () => {
  test("is the agent's tools that the mode allows, sorted and once", () => {
    const modes = resolveModes({ reviewer: ['fs.read'] });
    if (!modes.ok) throw new Error('the modes did not resolve');
    const { feeder_outside, interactive, investigate, reviewer } = modes.value;
    expect([
      effectiveTools(['shell', 'fs.edit', 'fs.read', 'fs.read'], feeder_outside),
      effectiveTools([], interactive),
      effectiveTools(['logs.read', 'fs.edit', 'shell'], investigate),
      effectiveTools(['shell.readonly', 'fs.read'], reviewer),
    ]).toEqual([['fs.read'], [], ['logs.read'], ['fs.read']]);
  });

  test("lets a team run read the project's logs and use the read-only and scratch shells, and never an outside author's run", () => {
    const modes = resolveModes({});
    if (!modes.ok) throw new Error('the modes did not resolve');
    const tools = ['fs.read', 'logs.read', 'shell.readonly', 'shell.scratch'] as const;
    expect([
      effectiveTools(tools, modes.value.feeder_team),
      effectiveTools(tools, modes.value.feeder_outside),
    ]).toEqual([['fs.read', 'logs.read', 'shell.readonly', 'shell.scratch'], ['fs.read']]);
  });
});
