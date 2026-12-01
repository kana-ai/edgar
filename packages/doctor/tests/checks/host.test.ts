import { err, ok, type Result } from '@edgar/core';
import { defineRuntime } from '@edgar/runtime';
import { describe, expect, test } from 'bun:test';
import { checkHost, type HostProbes } from '../../src/checks/host';

/**
 * Defines a runtime that runs a program, or none.
 * @param binary The program.
 * @param minimumVersion The oldest version of the program it supports, if it states one.
 * @returns The runtime slot a mount holds.
 */
function runtime(binary?: string, minimumVersion?: string): object {
  return defineRuntime({
    name: 'codex',
    capabilities: { resume: false, preToolHook: false, osSandboxOnly: true },
    ...(binary === undefined ? {} : { binary }),
    ...(minimumVersion === undefined ? {} : { minimumVersion }),
    create: () => err({ code: 'error_unused', kind: 'internal', message: '', fix: '' }),
  });
}

const sessions = { EDGAR_SESSION_ROOT: '/srv/edgar/sessions' };
const codex = [{ mountId: 'codex', runtime: runtime('codex') }];
const reads: { argv: readonly string[]; path: string | undefined }[] = [];

/**
 * Builds probes that answer every command and launcher with the given results.
 * @param read What each command answers.
 * @param executable What the launcher check answers.
 * @returns The probes, which record each command.
 */
function probes(
  read: Result<string, string>,
  executable: Result<void, string> = ok(undefined),
  text: Result<string, string> = ok(''),
): HostProbes {
  return {
    read: (argv, environment) => {
      reads.push({ argv, path: environment['PATH'] });
      return Promise.resolve(read);
    },
    executable: () => Promise.resolve(executable),
    text: () => Promise.resolve(text),
  };
}

describe('checkHost', () => {
  test('skips the probes on a host that runs no agent sessions', async () => {
    expect(await checkHost(codex, {}, false, probes(ok('')))).toEqual([
      expect.objectContaining({ name: 'agent sessions', status: 'skip' }),
    ]);
  });

  test('passes with the launcher and each runtime version, read on the session PATH', async () => {
    reads.length = 0;
    const environment = { ...sessions, EDGAR_SESSION_PATH: '/opt/agents/bin:/usr/bin' };
    const mounts = [
      ...codex,
      { mountId: 'slack', runtime: undefined },
      { mountId: 'edgar', runtime: runtime() },
    ];
    const checks = await checkHost(mounts, environment, false, probes(ok('codex-cli 0.46.0\n')));
    expect(checks).toEqual([
      expect.objectContaining({ name: 'session launcher', status: 'pass' }),
      expect.objectContaining({
        name: 'runtime binary',
        status: 'pass',
        mount: 'codex',
        detail: 'codex: codex-cli 0.46.0',
      }),
    ]);
    expect(reads).toEqual([{ argv: ['codex', '--version'], path: '/opt/agents/bin:/usr/bin' }]);
  });

  test('reads on the default session PATH when EDGAR_SESSION_PATH is unset', async () => {
    reads.length = 0;
    await checkHost(codex, sessions, false, probes(ok('codex-cli 0.46.0')));
    expect(reads.map((read) => read.path)).toEqual(['/usr/local/bin:/usr/bin:/bin']);
  });

  test('fails a runtime binary that does not run, with its stderr redacted and one fix', async () => {
    const stderr = 'it exited 1: auth failed for sk-ant-abcdefghijklmnopqrstuvwxyz0123';
    const [, binary] = await checkHost(codex, sessions, false, probes(err(stderr)));
    expect(binary).toMatchObject({
      name: 'runtime binary',
      status: 'fail',
      mount: 'codex',
      code: 'error_runtime_binary_unrunnable',
    });
    expect(binary?.detail).toContain('codex --version');
    expect(binary?.detail).toContain('[redacted]');
    expect(binary?.detail).not.toContain('sk-ant-');
  });

  test('keeps only the end of a long stderr', async () => {
    const [, binary] = await checkHost(
      codex,
      sessions,
      false,
      probes(err(`${'x'.repeat(5000)}end`)),
    );
    expect([(binary?.detail.length ?? 0) < 1000, binary?.detail.endsWith('end')]).toEqual([
      true,
      true,
    ]);
  });

  test.each([
    ['the minimum', 'codex-cli 0.172.0'],
    ['a newer version', 'codex-cli 0.180.2'],
  ])('passes a runtime binary at %s', async (_, output) => {
    const pinned = [{ mountId: 'codex', runtime: runtime('codex', '0.172.0') }];
    const [, binary] = await checkHost(pinned, sessions, false, probes(ok(output)));
    expect(binary).toMatchObject({ name: 'runtime binary', status: 'pass', mount: 'codex' });
  });

  test.each([
    ['an older version than the runtime needs', 'codex-cli 0.46.0'],
    ['no version number', 'codex-cli dev build'],
  ])('fails a runtime binary that reports %s', async (_, output) => {
    const pinned = [{ mountId: 'codex', runtime: runtime('codex', '0.172.0') }];
    const [, binary] = await checkHost(pinned, sessions, false, probes(ok(output)));
    expect(binary).toMatchObject({
      name: 'runtime binary',
      status: 'fail',
      mount: 'codex',
      code: 'error_runtime_version_too_old',
    });
  });

  test('leaves the stack helper out when no project runs a dev stack', async () => {
    const checks = await checkHost([], sessions, false, probes(ok('')));
    expect(checks.map((check) => check.name)).toEqual(['session launcher']);
  });

  test('passes the stack helper when the settings file sets every key it needs', async () => {
    const settings = ok(
      'SLOT_ROOT=/srv/slots\nWORKSPACE_ROOT=/srv/w\nSTACK_POOL_SIZE=4\nSTACK_USER=edgar-stack\n',
    );
    const [, stack] = await checkHost([], sessions, true, probes(ok(''), ok(undefined), settings));
    expect(stack).toMatchObject({ name: 'dev stack helper', status: 'pass' });
  });

  test('fails the stack helper, naming each key the settings file leaves out or empty', async () => {
    const settings = ok('SLOT_ROOT=/srv/slots\nSTACK_USER=\nAGENT_POOL_SIZE=4\n');
    const [, stack] = await checkHost([], sessions, true, probes(ok(''), ok(undefined), settings));
    expect(stack).toMatchObject({
      name: 'dev stack helper',
      status: 'fail',
      code: 'error_stack_settings_missing',
    });
    expect(stack?.detail).toContain('STACK_USER, STACK_POOL_SIZE, WORKSPACE_ROOT');
  });

  test('fails the stack helper with the reason when its settings file cannot be read', async () => {
    const denied = err("EACCES: permission denied, open '/etc/edgar-sessions.conf'");
    const [, stack] = await checkHost([], sessions, true, probes(ok(''), ok(undefined), denied));
    expect(stack).toMatchObject({
      name: 'dev stack helper',
      status: 'fail',
      code: 'error_stack_settings_unreadable',
    });
    expect(stack?.detail).toContain('EACCES');
  });

  test('fails a stack helper that cannot be run, before reading its settings', async () => {
    const [, stack] = await checkHost([], sessions, true, probes(ok(''), err('ENOENT')));
    expect(stack).toMatchObject({ status: 'fail', code: 'error_stack_helper_missing' });
  });

  test('fails a missing launcher with its own fix', async () => {
    const missing = err(
      "ENOENT: no such file or directory, access '/usr/local/sbin/edgar-session-run'",
    );
    const [launcher] = await checkHost([], sessions, false, probes(ok(''), missing));
    expect(launcher).toMatchObject({
      name: 'session launcher',
      status: 'fail',
      code: 'error_session_launcher_missing',
    });
  });

  test('skips the runtime binaries when the extensions did not load', async () => {
    const checks = await checkHost(undefined, sessions, false, probes(ok('')));
    expect(checks.map((check) => [check.name, check.status])).toEqual([
      ['session launcher', 'pass'],
      ['runtime binary', 'skip'],
    ]);
  });
});
