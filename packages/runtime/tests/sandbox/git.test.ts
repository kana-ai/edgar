import { afterAll, describe, expect, test } from 'bun:test';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { err, ok, problem, Secret, type Problem, type Result } from '@edgar/core';
import { errors } from '../../src/error';
import {
  credentialHelper,
  credentialsFor,
  gitArgv,
  gitCommand,
  gitEnvironment,
  heldLock,
  realFolder,
  type Warn,
} from '../../src/sandbox/git';
import { cloneConfig } from '../../src/sandbox/slots';

const root = await mkdtemp(join(tmpdir(), 'edgar-home-'));
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const credentials = {
  host: 'github.com',
  username: 'x-access-token',
  token: new Secret('ghp_secret-token-value'),
};
const url = 'https://github.com/acme/web.git';

/**
 * Tells whether a path is there, without following a link.
 * @param path The path.
 * @returns True when it is.
 */
function there(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

/**
 * Builds a warning sink that keeps the code of each warning.
 * @returns The sink and the codes it was given.
 */
function warnings(): { readonly log: Warn; readonly codes: (string | undefined)[] } {
  const codes: (string | undefined)[] = [];
  const log: Warn = (_message, fields) => {
    codes.push(fields['code']);
  };
  return { log, codes };
}

describe('the git port', () => {
  test.each([
    ['a mirror clone', ['clone', '--mirror', '--quiet', url, '/srv/mirrors/web.git']],
    ['a fetch', ['-C', '/srv/mirrors/web.git', 'fetch', '--prune', '--quiet', 'origin']],
  ])('gives %s the fixed helper, with the token only in its environment', (_name, args) => {
    const command = gitCommand(args, credentials);
    const argv = command.ok ? command.value.argv : [];
    expect([
      argv.some((word) => word.includes('ghp_secret-token-value')),
      argv.slice(-args.length),
      argv.filter((_word, index) => argv[index - 1] === '-c').slice(-3),
      command.ok ? command.value.environment : {},
    ]).toEqual([
      false,
      args,
      [
        'credential.helper=',
        `credential.https://github.com.helper=${credentialHelper}`,
        'credential.useHttpPath=false',
      ],
      {
        ...gitEnvironment,
        EDGAR_GIT_USERNAME: 'x-access-token',
        EDGAR_GIT_TOKEN: 'ghp_secret-token-value',
      },
    ]);
  });

  test('runs every git call with replacement objects off, so a checkout cannot swap a commit or a file', () => {
    expect(gitEnvironment).toMatchObject({ GIT_NO_REPLACE_OBJECTS: '1' });
  });

  test('keeps the helper text fixed: it prints the username and token from its environment and answers only get', () => {
    expect(credentialHelper).toBe(
      '!f() { test "$1" = get || exit 0; printf \'username=%s\\npassword=%s\\n\' "$EDGAR_GIT_USERNAME" "$EDGAR_GIT_TOKEN"; }; f',
    );
  });

  test.each([
    [
      'the slot clone from the mirror',
      ['clone', '--quiet', '--no-hardlinks', '/srv/mirrors/web.git', '/srv/slots/run-1'],
    ],
    ['a checkout', ['-C', '/srv/slots/run-1', 'checkout', '--quiet', '--detach', 'a'.repeat(40)]],
  ])('gives %s no credentials at all', (_name, args) => {
    expect(gitCommand(args, credentials)).toEqual({
      ok: true,
      value: { argv: gitArgv(args), environment: gitEnvironment },
    });
  });

  test('gives a fetch no credentials when the port has none', () => {
    const args = ['-C', '/srv/mirrors/web.git', 'fetch', 'origin'];
    expect(gitCommand(args, undefined)).toEqual({
      ok: true,
      value: { argv: gitArgv(args), environment: gitEnvironment },
    });
  });

  test.each([
    [
      'a remote URL that carries a token',
      'https://x-access-token:ghp_x@github.com/acme/web.git',
      credentials,
    ],
    ['a host that is not a plain name', url, { ...credentials, host: 'github.com/evil' }],
  ])('refuses %s, so no token is stored with the mirror', (_name, remote, given) => {
    expect(gitCommand(['clone', '--mirror', remote, '/srv/mirrors/web.git'], given)).toMatchObject({
      ok: false,
      error: { code: 'error_git_failed' },
    });
  });

  test('asks the source for a fresh token at each fetch, and never for a local command', async () => {
    const handed: string[] = [];
    const source = {
      host: 'github.com',
      username: 'x-access-token',
      token: (): Promise<Result<Secret, Problem>> => {
        const value = `ghs_token-${handed.length + 1}`;
        handed.push(value);
        return Promise.resolve(ok(new Secret(value)));
      },
    };
    const fetchArgs = ['-C', '/srv/mirrors/web.git', 'fetch', '--prune', '--quiet', 'origin'];
    const tokens = [];
    for (const args of [fetchArgs, ['-C', '/srv/slots/run-1', 'rev-parse', 'HEAD'], fetchArgs]) {
      const found = await credentialsFor(args, source);
      tokens.push(found.ok ? found.value?.token.reveal() : found.error.code);
    }
    expect(tokens).toEqual(['ghs_token-1', undefined, 'ghs_token-2']);
    expect(handed).toHaveLength(2);
  });

  test('returns the problem of a token the source cannot give, so git never runs', async () => {
    const failed = problem(errors, 'error_git_failed', {
      operation: 'token',
      target: 'github.com',
    });
    const source = { ...credentials, token: () => Promise.resolve(err(failed)) };
    expect(
      await credentialsFor(['clone', '--mirror', url, '/srv/mirrors/web.git'], source),
    ).toEqual({ ok: false, error: failed });
    expect(await credentialsFor(['clone', '--mirror', url, '/m'], undefined)).toEqual(
      ok(undefined),
    );
  });

  test('carries every clone config entry on each call, ahead of the arguments', () => {
    const argv = gitArgv(['-C', '/srv/slots/run-1', 'rev-parse', 'HEAD']);
    expect(argv.slice(0, 1 + cloneConfig.length * 2)).toEqual([
      'git',
      ...cloneConfig.flatMap((entry) => ['-c', entry]),
    ]);
    expect(argv.slice(-4)).toEqual(['-C', '/srv/slots/run-1', 'rev-parse', 'HEAD']);
    expect(argv).toContain('core.hooksPath=/dev/null');
  });

  test.each([
    ['missing', () => Promise.resolve()],
    ['symlink', (path: string, target: string) => symlink(target, path)],
    ['file', (path: string) => writeFile(path, 'x')],
    [
      'folder',
      async (path: string) => {
        await mkdir(path, { mode: 0o700 });
      },
    ],
  ] as const)(
    'makes a real folder of mode 0770 where there was a %s, never following a link',
    async (before, place) => {
      const folder = join(root, before);
      await mkdir(folder);
      const target = join(folder, 'target');
      await writeFile(target, 'kept');
      const path = join(folder, 'edgar-home');
      await place(path, target);
      expect(await realFolder(path, 0o770)).toEqual({ ok: true, value: undefined });
      const made = await lstat(path);
      expect([made.isDirectory(), made.mode & 0o7777, await readFile(target, 'utf8')]).toEqual([
        true,
        0o770,
        'kept',
      ]);
    },
  );

  test('runs work under a lock one holder at a time, and lets the lock go after', async () => {
    const mirror = join(root, 'mirrors', 'octo', 'web.git');
    const turn = { active: 0, most: 0 };
    const work = async (): Promise<Result<string, Problem>> => {
      turn.active += 1;
      turn.most = Math.max(turn.most, turn.active);
      await Bun.sleep(20);
      turn.active -= 1;
      return ok(mirror);
    };
    const held = await Promise.all([heldLock(mirror, work), heldLock(mirror, work)]);
    const left = await lstat(`${mirror}.lock`).then(
      () => true,
      () => false,
    );
    expect([held, turn.most, left]).toEqual([[ok(mirror), ok(mirror)], 1, false]);
  });

  test('takes over a lock left long ago by a process that died', async () => {
    const mirror = join(root, 'stale.git');
    await mkdir(`${mirror}.lock`);
    const old = new Date(Date.now() - 60 * 60 * 1000);
    await utimes(`${mirror}.lock`, old, old);
    expect(await heldLock(mirror, () => Promise.resolve(ok('fetched')))).toEqual(ok('fetched'));
  });

  test('fails with a typed error when the lock folder cannot be made', async () => {
    const blocked = join(root, 'blocked');
    await writeFile(blocked, '');
    expect(
      await heldLock(join(blocked, 'web.git'), () => Promise.resolve(ok('fetched'))),
    ).toMatchObject({ ok: false, error: { code: 'error_git_failed' } });
  });

  test('leaves a lock whose age it cannot read where it is, and waits for it', async () => {
    const mirror = join(root, 'unreadable.git');
    const lock = `${mirror}.lock`;
    await symlink(join(root, 'nowhere'), lock);
    const held = heldLock(mirror, () => Promise.resolve(ok('fetched')));
    await Bun.sleep(600);
    const kept = await there(lock);
    await rm(lock, { force: true });
    expect([kept, await held]).toEqual([true, ok('fetched')]);
  });

  test('lets go only of its own lock, so a lock another holder took over stays', async () => {
    const mirror = join(root, 'taken.git');
    const lock = `${mirror}.lock`;
    const { log, codes } = warnings();
    const held = await heldLock(
      mirror,
      async () => {
        await rename(lock, `${lock}.moved`);
        await mkdir(lock);
        await writeFile(join(lock, 'owner'), 'another holder');
        return ok('fetched');
      },
      log,
    );
    expect([held, await there(lock), codes]).toEqual([ok('fetched'), true, []]);
  });

  test('lets the lock go when the work throws', async () => {
    const mirror = join(root, 'thrown.git');
    const thrown = await heldLock(mirror, () => Promise.reject(new Error('a bug'))).then(
      () => false,
      () => true,
    );
    expect([thrown, await there(`${mirror}.lock`)]).toEqual([true, false]);
  });

  test('keeps a good fetch when its lock cannot be let go, and warns with the code', async () => {
    const mirror = join(root, 'lost.git');
    const { log, codes } = warnings();
    const held = await heldLock(
      mirror,
      async () => {
        await rm(`${mirror}.lock`, { recursive: true });
        return ok('fetched');
      },
      log,
    );
    expect([held, codes]).toEqual([ok('fetched'), ['error_git_failed']]);
  });
});
