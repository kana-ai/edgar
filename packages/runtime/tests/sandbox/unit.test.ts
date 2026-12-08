import { describe, expect, test } from 'bun:test';
import { sessionId } from '@edgar/core';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  networkProperties,
  readOnlyPaths,
  sessionUnit,
  unitProperties,
  type UnitProperty,
  type UnitSpec,
} from '../../src/sandbox/unit';

const id = sessionId.parse('0190f5e2-7c1a-7000-8000-000000000001');
const everything = new Set<UnitProperty>([...unitProperties, ...networkProperties]);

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

  test('asks the launcher to make each read-only path of the slot read-only, after the cache', () => {
    const readOnly = ['/srv/slots/run-1/CLAUDE.md', '/srv/slots/run-1/certs'];
    const unit = sessionUnit(
      { ...reviewer, cache: '/srv/cache/projects/qa', readOnly },
      everything,
    );
    expect(unit.ok ? unit.value.argv.slice(9, -3) : []).toEqual([
      '--cache',
      '/srv/cache/projects/qa',
      '--read-only',
      '/srv/slots/run-1/CLAUDE.md',
      '--read-only',
      '/srv/slots/run-1/certs',
      '--',
    ]);
  });

  test('asks the launcher for no network after every other option', () => {
    const unit = sessionUnit(
      {
        ...reviewer,
        cache: '/srv/cache/projects/qa',
        readOnly: ['/srv/slots/run-1/CLAUDE.md'],
        network: 'none',
      },
      everything,
    );
    expect(unit.ok ? unit.value.argv.slice(9, -3) : []).toEqual([
      '--cache',
      '/srv/cache/projects/qa',
      '--read-only',
      '/srv/slots/run-1/CLAUDE.md',
      '--no-network',
      '--',
    ]);
  });

  test.each(networkProperties)(
    'refuses no network on a host that cannot enforce %s, and still runs every other session there',
    (property) => {
      const host = new Set([...everything].filter((name) => name !== property));
      expect(sessionUnit({ ...reviewer, network: 'none' }, host)).toMatchObject({
        ok: false,
        error: { code: 'error_sandbox_unenforceable' },
      });
      expect(sessionUnit(reviewer, host).ok).toBe(true);
    },
  );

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

  test.each([
    'IPAddressDeny',
    'StopPropagatedFrom',
    'User',
    'ReadOnlyPaths',
    'ProtectProc',
    'ProcSubset',
  ] as const)('refuses a host that cannot enforce %s', (property) => {
    const host = new Set(unitProperties.filter((name) => name !== property));
    expect(sessionUnit(reviewer, host)).toMatchObject({
      ok: false,
      error: { code: 'error_sandbox_unenforceable' },
    });
  });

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
    { ...reviewer, readOnly: ['/srv/slots/run-10/CLAUDE.md'] },
    { ...reviewer, readOnly: ['/srv/slots/run-1/my notes.md'] },
  ])('refuses a spec it cannot build safely (%#)', (spec) => {
    expect(sessionUnit(spec, everything)).toMatchObject({
      ok: false,
      error: { code: 'error_sandbox_invalid' },
    });
  });
});

describe('readOnlyPaths', () => {
  test('lists the existing paths a never_edit glob matches, leaving out .git and symbolic links', async () => {
    const slot = await mkdtemp(join(tmpdir(), 'edgar-slot-'));
    await mkdir(join(slot, 'certs'));
    await mkdir(join(slot, '.git'));
    await Promise.all([
      writeFile(join(slot, 'CLAUDE.md'), 'Rules.'),
      writeFile(join(slot, 'certs', 'key.pem'), 'key'),
      writeFile(join(slot, '.git', 'key.pem'), 'key'),
      writeFile(join(slot, 'server.js'), 'serve();'),
    ]);
    await symlink(join(slot, 'server.js'), join(slot, 'link.pem'));
    const found = readOnlyPaths(slot, ['CLAUDE.md', '**/*.pem', 'missing.md']);
    await rm(slot, { recursive: true });
    expect(found).toEqual({
      ok: true,
      value: [join(slot, 'CLAUDE.md'), join(slot, 'certs/key.pem')],
    });
  });

  test('lists nothing for a project that protects nothing', () => {
    expect(readOnlyPaths('/srv/slots/missing', [])).toEqual({ ok: true, value: [] });
  });

  test('refuses a slot it cannot read with error_sandbox_invalid', () => {
    expect(readOnlyPaths(join(tmpdir(), 'edgar-no-such-slot'), ['CLAUDE.md'])).toMatchObject({
      ok: false,
      error: { code: 'error_sandbox_invalid' },
    });
  });
});
