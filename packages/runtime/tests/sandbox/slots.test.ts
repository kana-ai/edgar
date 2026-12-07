import { describe, expect, test } from 'bun:test';
import { err, ok, problem, runId, type Problem, type Result } from '@edgar/core';
import { errors } from '../../src/error';
import { cloneConfig, savedRef, slots, type GitPort } from '../../src/sandbox/slots';
import { unitSandbox } from '../../src/sandbox/unit';

const run = runId.parse('0190f5e2-7c1a-7000-8000-000000000001');
const repository = { name: 'web', url: 'https://example.com/web.git' };
const folders = { slots: '/srv/slots', mirrors: '/srv/mirrors' };

/**
 * Builds a fake git that keeps paths in a set and records each command.
 * @param failing Commands whose first argument after any -C path fails.
 * @param answer What a command prints in place of the default, or undefined for the default; the saved ref is read only when it answers for it.
 * @returns The port, its paths and its log.
 */
function fakeGit(
  failing: readonly string[] = [],
  answer: (args: readonly string[]) => string | undefined = () => undefined,
): {
  readonly git: GitPort;
  readonly paths: Set<string>;
  readonly log: string[][];
  readonly folders: string[];
  readonly remote: { active: number; most: number };
} {
  const folders: string[] = [];
  const paths = new Set<string>();
  const log: string[][] = [];
  const remote = { active: 0, most: 0 };
  const held = new Map<string, Promise<unknown>>();
  const git: GitPort = {
    run: async (args) => {
      log.push([...args]);
      const verb = args[0] === '-C' ? (args[2] ?? '') : (args[0] ?? '');
      const reaches = verb === 'fetch' || args.includes('--mirror') ? 1 : 0;
      remote.active += reaches;
      remote.most = Math.max(remote.most, remote.active);
      await Promise.resolve();
      remote.active -= reaches;
      const target = args.at(-1) ?? '';
      const answered = answer(args);
      const fails = failing.includes(verb) || (target === savedRef && answered === undefined);
      paths.add(fails || verb !== 'clone' ? '' : target);
      const result: Result<string, Problem> = fails
        ? err(problem(errors, 'error_git_failed', { operation: verb, target }))
        : ok(
            answered ??
              (verb !== 'rev-parse'
                ? ''
                : args.includes('--verify')
                  ? `${'c'.repeat(40)}\n`
                  : 'true\n'),
          );
      return result;
    },
    exists: (path) => Promise.resolve(paths.has(path)),
    remove: (path) => {
      paths.delete(path);
      return Promise.resolve();
    },
    folder: (path, mode) => {
      folders.push(`${path} ${mode.toString(8)}`);
      const result: Result<void, Problem> = failing.includes('folder')
        ? err(problem(errors, 'error_slot_home_failed', { path }))
        : ok(undefined);
      return Promise.resolve(result);
    },
    lock: (path, work) => {
      const turn = (held.get(path) ?? Promise.resolve()).then(work);
      held.set(path, turn);
      return turn;
    },
  };
  return { git, paths, log, folders, remote };
}

describe('slots', () => {
  test('creates a slot from the mirror, once per run id', async () => {
    const fake = fakeGit();
    const service = slots(folders, fake.git);
    const first = await service.create(run, repository);
    const second = await service.create(run, repository);
    expect(first).toEqual({ ok: true, value: { runId: run, path: `/srv/slots/${run}` } });
    expect(second).toEqual(first);
    expect(fake.log.filter((args) => args[0] === 'clone').map((args) => args.at(-1))).toEqual([
      '/srv/mirrors/web.git',
      `/srv/slots/${run}`,
    ]);
  });

  test('clones with hooks, filters, fsmonitor and pager off', async () => {
    const fake = fakeGit();
    await slots(folders, fake.git).create(run, repository);
    const clone = fake.log.find((args) => args.at(-1) === `/srv/slots/${run}`) ?? [];
    expect(clone.filter((_arg, index) => clone[index - 1] === '--config')).toEqual([
      ...cloneConfig,
    ]);
    expect(
      [
        'core.hooksPath=/dev/null',
        'core.fsmonitor=false',
        'core.trustctime=false',
        'core.pager=cat',
      ].filter((entry) => !cloneConfig.includes(entry)),
    ).toEqual([]);
  });

  test('a lost slot is one typed error, answered by removing and creating it again', async () => {
    const fake = fakeGit(['rev-parse']);
    const service = slots(folders, fake.git);
    await service.create(run, repository);
    const lost = await service.create(run, repository);
    await service.remove(run);
    await service.remove(run);
    expect(lost).toMatchObject({ ok: false, error: { code: 'error_slot_lost' } });
    expect(await slots(folders, fakeGit().git).create(run, repository)).toMatchObject({ ok: true });
  });

  test('removes a slot through the release it is given, so the files a sandboxed session wrote go too', async () => {
    const fake = fakeGit();
    const released: string[] = [];
    const service = slots(folders, fake.git, async (id) => {
      released.push(id);
    });
    await service.create(run, repository);
    await service.remove(run);
    expect([released, await fake.git.exists(`/srv/slots/${run}`)]).toEqual([[run], true]);
  });

  test('leaves a real session home of mode 0770 in a new slot, a reused one and one at a base commit', async () => {
    const fake = fakeGit();
    const service = slots(folders, fake.git);
    await service.create(run, repository);
    await service.create(run, repository);
    await slots(folders, fakeGit().git).create(run, repository);
    const based = fakeGit();
    await slots(folders, based.git).create(run, repository, 'a'.repeat(40));
    expect([fake.folders, based.folders]).toEqual([
      [`/srv/slots/${run}/.git/edgar-home 770`, `/srv/slots/${run}/.git/edgar-home 770`],
      [`/srv/slots/${run}/.git/edgar-home 770`],
    ]);
  });

  test('removes a slot whose session home cannot be made, so a retry clones again', async () => {
    const fake = fakeGit(['folder']);
    const created = await slots(folders, fake.git).create(run, repository);
    expect(created).toMatchObject({ ok: false, error: { code: 'error_slot_home_failed' } });
    expect(fake.paths.has(`/srv/slots/${run}`)).toBe(false);
  });

  test('mirror fetches are single-flight', async () => {
    const fake = fakeGit();
    const service = slots(folders, fake.git);
    const fetched = await Promise.all([
      service.fetchMirror(repository),
      service.fetchMirror(repository),
    ]);
    await service.fetchMirror(repository);
    expect(fetched).toEqual([ok('/srv/mirrors/web.git'), ok('/srv/mirrors/web.git')]);
    expect(
      fake.log.map((args) => args.filter((arg) => arg === 'clone' || arg === 'fetch')),
    ).toEqual([['clone'], ['fetch']]);
  });

  test('two services on one host fetch a mirror one at a time, as two worker processes do', async () => {
    const fake = fakeGit();
    const fetched = await Promise.all([
      slots(folders, fake.git).fetchMirror(repository),
      slots(folders, fake.git).fetchMirror(repository),
    ]);
    expect([fetched, fake.remote.most]).toEqual([
      [ok('/srv/mirrors/web.git'), ok('/srv/mirrors/web.git')],
      1,
    ]);
  });

  test('a failed fetch is one typed error', async () => {
    expect(await slots(folders, fakeGit(['clone']).git).create(run, repository)).toMatchObject({
      ok: false,
      error: { code: 'error_git_failed' },
    });
  });

  test('checks out a given base commit after the clone, so a run can start from an older commit', async () => {
    const fake = fakeGit();
    const base = 'a'.repeat(40);
    const created = await slots(folders, fake.git).create(run, repository, base);
    expect(created).toEqual({ ok: true, value: { runId: run, path: `/srv/slots/${run}` } });
    expect(fake.log.at(-1)).toEqual([
      '-C',
      `/srv/slots/${run}`,
      'checkout',
      '--quiet',
      '--detach',
      base,
    ]);
  });

  test('moves a reused slot with a clean tree to a newer base, so its diff reads against a commit it holds', async () => {
    const fake = fakeGit();
    const service = slots(folders, fake.git);
    await service.create(run, repository);
    const base = 'a'.repeat(40);
    const moved = await service.create(run, repository, base);
    expect(moved).toEqual({ ok: true, value: { runId: run, path: `/srv/slots/${run}` } });
    expect(fake.log.slice(-2)).toEqual([
      ['-C', `/srv/slots/${run}`, 'fetch', '--quiet', 'origin'],
      ['-C', `/srv/slots/${run}`, 'checkout', '--quiet', '--detach', base],
    ]);
  });

  test('leaves a reused slot that already sits at the base where it is, fetching nothing', async () => {
    const base = 'a'.repeat(40);
    const fake = fakeGit([], (args) => (args.at(-1) === 'HEAD' ? `${base}\n` : undefined));
    const service = slots(folders, fake.git);
    await service.create(run, repository, base);
    const before = fake.log.length;
    expect(await service.create(run, repository, base)).toMatchObject({ ok: true });
    expect(fake.log.slice(before).map((args) => args[2])).toEqual(['rev-parse', 'rev-parse']);
  });

  test('leaves a reused slot whose tree holds changes on the base where it is, so no change is lost', async () => {
    const fake = fakeGit([], (args) => (args[2] === 'status' ? ' M README.md\n' : undefined));
    const service = slots(folders, fake.git);
    await service.create(run, repository);
    const base = 'a'.repeat(40);
    expect(await service.create(run, repository, base)).toMatchObject({ ok: true });
    expect(fake.log.some((args) => args[2] === 'checkout')).toBe(false);
    expect(fake.log.at(-1)).toEqual([
      '-C',
      `/srv/slots/${run}`,
      'merge-base',
      '--is-ancestor',
      base,
      'HEAD',
    ]);
  });

  test('refuses a reused slot whose tree holds changes at another commit than the base, never handing it back there', async () => {
    const fake = fakeGit(['merge-base'], (args) =>
      args[2] === 'status' ? ' M README.md\n' : undefined,
    );
    const service = slots(folders, fake.git);
    await service.create(run, repository);
    const moved = await service.create(run, repository, 'a'.repeat(40));
    expect(moved).toMatchObject({ ok: false, error: { code: 'error_slot_not_at_base' } });
    expect(fake.log.some((args) => args[2] === 'checkout' || args[2] === 'reset')).toBe(false);
    expect(fake.paths.has(`/srv/slots/${run}`)).toBe(true);
  });

  test("refuses a clean reused slot whose saved ref keeps the run's own commits off the base", async () => {
    const saved = `${'d'.repeat(40)}\n`;
    const fake = fakeGit(['merge-base'], (args) => (args.at(-1) === savedRef ? saved : undefined));
    const service = slots(folders, fake.git, undefined, unitSandbox);
    await service.create(run, repository);
    const moved = await service.create(run, repository, 'a'.repeat(40));
    expect(moved).toMatchObject({ ok: false, error: { code: 'error_slot_not_at_base' } });
    expect(fake.log.some((args) => args[2] === 'checkout')).toBe(false);
  });

  test('leaves a reused slot with changes where it is when the base is a branch, which only says where a new slot starts', async () => {
    const fake = fakeGit(['merge-base'], (args) =>
      args[2] === 'status' ? ' M README.md\n' : undefined,
    );
    const service = slots(folders, fake.git);
    await service.create(run, repository);
    expect(await service.create(run, repository, 'main')).toMatchObject({ ok: true });
    expect(fake.log.some((args) => args[2] === 'checkout' || args[2] === 'merge-base')).toBe(false);
  });

  test("leaves a clean reused slot that keeps the run's own commits on its saved ref where it is, so they are not lost", async () => {
    const saved = `${'d'.repeat(40)}\n`;
    const fake = fakeGit([], (args) => (args.at(-1) === savedRef ? saved : undefined));
    const service = slots(folders, fake.git, undefined, unitSandbox);
    await service.create(run, repository);
    expect(await service.create(run, repository, 'a'.repeat(40))).toMatchObject({ ok: true });
    expect(fake.log.some((args) => args[2] === 'checkout' || args[2] === 'fetch')).toBe(false);
  });

  test('moves such a slot to the base under a sandbox that states no protection of the checkout history', async () => {
    const saved = `${'d'.repeat(40)}\n`;
    const fake = fakeGit([], (args) => (args.at(-1) === savedRef ? saved : undefined));
    const service = slots(folders, fake.git);
    await service.create(run, repository);
    expect(await service.create(run, repository, 'a'.repeat(40))).toMatchObject({ ok: true });
    expect(fake.log.some((args) => args.at(-1) === savedRef)).toBe(false);
    expect(fake.log.some((args) => args[2] === 'checkout')).toBe(true);
  });

  test('fails a reused slot that cannot reach the base, without removing it', async () => {
    const fake = fakeGit();
    const service = slots(folders, fake.git);
    await service.create(run, repository);
    const failing = slots(folders, {
      ...fake.git,
      run: (args) =>
        args[2] === 'checkout'
          ? Promise.resolve(
              err(problem(errors, 'error_git_failed', { operation: 'checkout', target: '' })),
            )
          : fake.git.run(args),
    });
    const moved = await failing.create(run, repository, 'a'.repeat(40));
    expect(moved).toMatchObject({ ok: false, error: { code: 'error_git_failed' } });
    expect(fake.paths.has(`/srv/slots/${run}`)).toBe(true);
  });

  test('removes the slot when the base commit cannot be checked out, so a retry starts clean', async () => {
    const fake = fakeGit(['checkout']);
    const created = await slots(folders, fake.git).create(run, repository, 'b'.repeat(40));
    expect(created).toMatchObject({ ok: false, error: { code: 'error_git_failed' } });
    expect(fake.paths.has(`/srv/slots/${run}`)).toBe(false);
  });

  test('resolves a branch base to its commit in the mirror and checks that commit out', async () => {
    const fake = fakeGit();
    const created = await slots(folders, fake.git).create(run, repository, 'edgar-test/base-dos');
    expect(created).toEqual({ ok: true, value: { runId: run, path: `/srv/slots/${run}` } });
    expect(fake.log).toContainEqual([
      '-C',
      '/srv/mirrors/web.git',
      'rev-parse',
      '--verify',
      '--quiet',
      'refs/heads/edgar-test/base-dos^{commit}',
    ]);
    expect(fake.log.at(-1)).toEqual([
      '-C',
      `/srv/slots/${run}`,
      'checkout',
      '--quiet',
      '--detach',
      'c'.repeat(40),
    ]);
  });

  test('never moves a clean reused slot for a branch, which only says where a new slot starts', async () => {
    const fake = fakeGit();
    const service = slots(folders, fake.git);
    await service.create(run, repository, 'a'.repeat(40));
    const before = fake.log.length;
    expect(await service.create(run, repository, 'main')).toEqual({
      ok: true,
      value: { runId: run, path: `/srv/slots/${run}` },
    });
    const after = fake.log.slice(before).map((args) => args[2]);
    expect(after).not.toContain('checkout');
    expect(after).not.toContain('fetch');
  });

  test('fails a branch the mirror does not have before cloning the slot', async () => {
    const fake = fakeGit(['rev-parse']);
    const created = await slots(folders, fake.git).create(run, repository, 'gone');
    expect(created).toMatchObject({ ok: false, error: { code: 'error_git_failed' } });
    expect(fake.log.some((args) => args.at(-1) === `/srv/slots/${run}`)).toBe(false);
  });

  test('refuses a base that is neither a commit nor a branch name before cloning anything', async () => {
    const fake = fakeGit();
    const created = await slots(folders, fake.git).create(run, repository, '--upload-pack=x');
    expect(created).toMatchObject({ ok: false, error: { code: 'error_git_failed' } });
    expect(fake.log).toEqual([]);
  });
});
