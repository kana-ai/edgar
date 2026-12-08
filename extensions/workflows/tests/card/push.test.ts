import { describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import { pushed, type PushTarget } from '../../src/card/push';
import { base, made, ports, world, type World } from '../shared/world';

/**
 * A later push onto the branch's head, whose earlier push changed the given paths.
 * @param state The world.
 * @param held The paths the branch changes.
 * @returns The target.
 */
function later(state: World, held: readonly string[]): PushTarget {
  return {
    input: { trust: 'team' },
    project: state.project,
    slot: { path: '/slots/run', base },
    branch: 'edgar/run',
    onto: made,
    held,
  };
}

/**
 * The ports, reading a file the checkout deleted as gone.
 * @param state The world.
 * @param gone The path the checkout no longer has.
 * @returns The ports.
 */
function without(state: World, gone: string): ReturnType<typeof ports> {
  const faked = ports(state);
  return {
    ...faked,
    read: async (slot, path) => (path === gone ? ok(null) : faked.read(slot, path)),
  };
}

describe('pushed', () => {
  test('a later push sends a file the checkout put back as the base has it, and deletes a new file it removed', async () => {
    const state = world();
    state.tree = { ...state.tree, recorded: ['src/button.ts'], changed: ['src/button.ts'] };
    state.contents.set('src/form.ts', 'as the base has it');
    const held = ['src/button.ts', 'src/form.ts', 'src/added.ts'];
    const push = await pushed(
      without(state, 'src/added.ts'),
      later(state, held),
      'Fix',
      AbortSignal.timeout(1000),
    );
    expect(push).toEqual(ok({ head: made, held: ['src/button.ts'] }));
    expect(state.commits[0]?.expectedHead).toBe(made);
    expect(
      state.commits[0]?.files.map((file) => [
        file.path,
        file.contents === null ? null : new TextDecoder().decode(file.contents),
      ]),
    ).toEqual([
      ['src/button.ts', 'contents of src/button.ts'],
      ['src/form.ts', 'as the base has it'],
      ['src/added.ts', null],
    ]);
  });

  test('a merge commit sends only the change against the base it merges', async () => {
    const state = world();
    const target = { ...later(state, ['src/form.ts']), merge: base };
    const push = await pushed(ports(state), target, 'Merge', AbortSignal.timeout(1000));
    expect(push.ok).toBe(true);
    expect(state.commits[0]?.files.map((file) => file.path)).toEqual([
      'src/button.ts',
      'tests/button.test.ts',
    ]);
  });

  test("a card's push sends a protected path, and a review's push refuses one it does not keep as the author wrote it", async () => {
    const state = world();
    state.project = { ...state.project, protected: ['.github/**'] };
    const target = later(state, ['.github/workflows/ci.yml']);
    const card = await pushed(ports(state), target, 'Fix', AbortSignal.timeout(1000));
    expect(card.ok).toBe(true);
    const review = world();
    const kept = {
      ...later(review, ['.github/workflows/ci.yml']),
      kept: { globs: ['.github/**'], cleared: [] },
    };
    const refused = await pushed(ports(review), kept, 'Fix', AbortSignal.timeout(1000));
    expect(refused).toMatchObject({ ok: false, error: { code: 'error_protected_path' } });
    expect(review.commits).toEqual([]);
  });

  test('a push that sends a never_edit path, held or in a saved commit, is refused before any commit', async () => {
    const state = world();
    state.project = { ...state.project, neverEdit: ['certs/**'] };
    const held = await pushed(
      ports(state),
      later(state, ['certs/key.pem']),
      'Fix',
      AbortSignal.timeout(1000),
    );
    const saved = [{ message: 'Round 1', files: [{ path: 'certs/ca.pem', contents: null }] }];
    const layered = await pushed(
      ports(state),
      later(state, []),
      'Fix',
      AbortSignal.timeout(1000),
      saved,
    );
    expect([held, layered]).toMatchObject([
      { ok: false, error: { code: 'error_never_edit_path' } },
      { ok: false, error: { code: 'error_never_edit_path' } },
    ]);
    expect(state.commits).toEqual([]);
  });

  test('a checkout that put every change back is an empty change, not a push', async () => {
    const state = world();
    state.tree = { ...state.tree, recorded: [], changed: [] };
    const push = await pushed(
      ports(state),
      later(state, ['src/button.ts']),
      'Fix',
      AbortSignal.timeout(1000),
    );
    expect(push).toMatchObject({ ok: false, error: { code: 'error_change_empty' } });
    expect(state.commits).toEqual([]);
  });
});
