import { describe, expect, test } from 'bun:test';
import { newest, satisfies, semverRange } from '../../src/dependencies/versions';

/**
 * Builds a release that was never withdrawn.
 * @param version Its version.
 * @returns The release.
 */
function kept(version: string) {
  return { version, yanked: false };
}

describe('satisfies', () => {
  test('reads semantic version ranges for node packages: caret, tilde, ||, hyphens and wildcards', () => {
    expect(satisfies('node', kept('7.0.0'), '^7.0.0')).toBe(true);
    expect(satisfies('node', kept('7.0.0'), '^8.0.0')).toBe(false);
    expect(satisfies('node', kept('1.2.9'), '~1.2.0')).toBe(true);
    expect(satisfies('node', kept('2.1.0'), '1.x || >=2.1')).toBe(true);
    expect(satisfies('node', kept('1.5.0'), '1.0.0 - 2.0.0')).toBe(true);
    expect(satisfies('node', kept('7.0.0'), '*')).toBe(true);
    expect(satisfies('node', kept('7.0.0'), '')).toBe(true);
  });

  test('never reads text that is no range as one, which semver would take as any version', () => {
    expect(semverRange('latest')).toBe(false);
    expect(semverRange('garbage!!')).toBe(false);
    expect(satisfies('node', kept('7.0.0'), 'latest')).toBe(false);
  });

  test('reads a bare Cargo version as a caret and commas as all of their comparators', () => {
    expect(satisfies('rust', kept('1.0.4'), '1.0')).toBe(true);
    expect(satisfies('rust', kept('2.0.0'), '1.0')).toBe(false);
    expect(satisfies('rust', kept('0.1.10'), '0.1')).toBe(true);
    expect(satisfies('rust', kept('0.2.0'), '0.1')).toBe(false);
    expect(satisfies('rust', kept('1.5.0'), '>=1.2, <1.6')).toBe(true);
    expect(satisfies('rust', kept('1.2.3'), '=1.2.3')).toBe(true);
    expect(satisfies('rust', kept('1.0.4'), '~1.0')).toBe(true);
  });

  test('takes a withdrawn crate never, and a withdrawn Python release only for an exact pin', () => {
    const withdrawn = { version: '19.0.1', yanked: true };
    expect(satisfies('rust', withdrawn, '19.0.1')).toBe(false);
    expect(satisfies('python', withdrawn, '>=19.0')).toBe(false);
    expect(satisfies('python', withdrawn, '==19.0.1')).toBe(true);
  });

  test('takes only the exact version for a Go module, a pseudo-version included', () => {
    const pseudo = 'v0.0.0-20161208181325-20d25e280405';
    expect(satisfies('go', kept('v1.4.0'), 'v1.4.0')).toBe(true);
    expect(satisfies('go', kept('v1.4.0'), 'v1.4.1')).toBe(false);
    expect(satisfies('go', kept(pseudo), pseudo)).toBe(true);
  });
});

describe('newest', () => {
  test('finds the newest final release, leaving out withdrawn ones and pre-releases', () => {
    const python = [kept('19.0.2'), kept('20.0.0rc1'), { version: '19.0.3', yanked: true }];
    expect(newest('python', python)).toBe('19.0.2');
    const semver = [kept('1.9.0'), kept('1.10.0'), kept('2.0.0-beta.1')];
    expect(newest('node', semver)).toBe('1.10.0');
    expect(newest('go', [kept('v1.6.0'), kept('v1.10.0')])).toBe('v1.10.0');
    expect(newest('rust', [])).toBeUndefined();
  });
});
