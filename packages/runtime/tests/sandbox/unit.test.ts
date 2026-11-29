import { describe, expect, test } from 'bun:test';
import { sessionId } from '@edgar/core';
import { sessionUnit, unitProperties, type UnitSpec } from '../../src/sandbox/unit';

const id = sessionId.parse('0190f5e2-7c1a-7000-8000-000000000001');
const everything = new Set(unitProperties);

const reviewer: UnitSpec = {
  sessionId: id,
  slot: '/srv/slots/run-1',
  sessionRoot: '/srv/sessions',
  access: 'read-only',
  limits: { memoryMaxBytes: 2_147_483_648, tasksMax: 256, runtimeMaxSeconds: 1_800 },
  environment: { PATH: '/usr/bin', OPENAI_API_KEY: 'session-token-value' },
  command: ['codex', 'exec', '--json'],
};

describe('sessionUnit', () => {
  test('calls the root launcher through sudo with checked values only, and puts the variables in an environment file', () => {
    expect(sessionUnit(reviewer, everything)).toEqual({
      ok: true,
      value: {
        name: `edgar-session-${id}`,
        argv: [
          'sudo',
          '-n',
          '/usr/local/sbin/edgar-session-run',
          id,
          'ro',
          '/srv/slots/run-1',
          '2147483648',
          '256',
          '1800',
          '--',
          'codex',
          'exec',
          '--json',
        ],
        environmentFile: {
          path: `/srv/sessions/${id}.env`,
          text: 'OPENAI_API_KEY="session-token-value"\nPATH="/usr/bin"\n',
        },
      },
    });
  });

  test('asks the launcher for a read-write slot for a writer', () => {
    const unit = sessionUnit({ ...reviewer, access: 'read-write' }, everything);
    expect(unit.ok ? unit.value.argv.slice(3, 6) : []).toEqual([id, 'rw', '/srv/slots/run-1']);
  });

  test('passes a setup step its one extra writable cache folder before the command', () => {
    const unit = sessionUnit({ ...reviewer, cache: '/srv/cache/projects/qa' }, everything);
    expect(unit.ok ? unit.value.argv.slice(8) : []).toEqual([
      '1800',
      '--cache',
      '/srv/cache/projects/qa',
      '--',
      'codex',
      'exec',
      '--json',
    ]);
  });

  test('passes a shell script to the unit as written, though systemd expands ${...} in a command line', () => {
    const script = 'out=$c/${dir##*-}; echo $$';
    const unit = sessionUnit({ ...reviewer, command: ['/bin/sh', '-c', script] }, everything);
    expect(unit.ok ? unit.value.argv.slice(-3) : []).toEqual([
      '/bin/sh',
      '-c',
      'out=$$c/$${dir##*-}; echo $$$$',
    ]);
  });

  test('escapes what systemd reads specially inside a quoted value', () => {
    const unit = sessionUnit({ ...reviewer, environment: { TOKEN: 'a"b\\c$d`e' } }, everything);
    expect(unit.ok ? unit.value.environmentFile.text : '').toBe('TOKEN="a\\"b\\\\c\\$d\\`e"\n');
  });

  test('keeps a value of several lines inside its quotes, which systemd reads as one value', () => {
    const environment = { PATHS: 'a.ts\nINJECTED="x"\n#b.ts' };
    const unit = sessionUnit({ ...reviewer, environment }, everything);
    expect(unit.ok ? unit.value.environmentFile.text : '').toBe(
      'PATHS="a.ts\nINJECTED=\\"x\\"\n#b.ts"\n',
    );
  });

  test('keeps the lowercase proxy variables that curl and pip read', () => {
    const unit = sessionUnit(
      { ...reviewer, environment: { https_proxy: 'http://127.0.0.1:7002' } },
      everything,
    );
    expect(unit.ok ? unit.value.environmentFile.text : '').toBe(
      'https_proxy="http://127.0.0.1:7002"\n',
    );
  });

  test.each(['IPAddressDeny', 'User', 'ReadOnlyPaths', 'ProtectProc', 'ProcSubset'] as const)(
    'refuses a host that cannot enforce %s',
    (property) => {
      const host = new Set(unitProperties.filter((name) => name !== property));
      expect(sessionUnit(reviewer, host)).toMatchObject({
        ok: false,
        error: { code: 'error_sandbox_unenforceable' },
      });
    },
  );

  test.each([
    { ...reviewer, slot: 'relative/slot' },
    { ...reviewer, slot: '/srv/slots/with space' },
    { ...reviewer, sessionRoot: 'sessions' },
    { ...reviewer, cache: 'projects/qa' },
    { ...reviewer, cache: '/srv/cache/projects/q a' },
    { ...reviewer, sessionId: sessionId.parse('0190F5E2-7C1A-7000-8000-000000000001') },
    { ...reviewer, command: [] },
    { ...reviewer, limits: { ...reviewer.limits, tasksMax: 0 } },
    { ...reviewer, limits: { ...reviewer.limits, memoryMaxBytes: 1.5 } },
    { ...reviewer, environment: { 'BAD NAME': 'x' } },
    { ...reviewer, environment: { TOKEN: 'one\r\nINJECTED=two' } },
    { ...reviewer, environment: { TOKEN: 'one\0two' } },
  ])('refuses a spec it cannot build safely (%#)', (spec) => {
    expect(sessionUnit(spec, everything)).toMatchObject({
      ok: false,
      error: { code: 'error_sandbox_invalid' },
    });
  });
});
