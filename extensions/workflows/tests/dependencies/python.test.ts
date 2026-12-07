import { describe, expect, test } from 'bun:test';
import {
  comparePython,
  poetrySpecifier,
  pythonSatisfies,
  pythonVersion,
} from '../../src/dependencies/python';

/**
 * Orders two versions that must both read.
 * @param left One version.
 * @param right The other.
 * @returns The sign of their order.
 */
function order(left: string, right: string): number {
  const read = [pythonVersion(left), pythonVersion(right)];
  const [first, second] = read;
  if (first === undefined || second === undefined) throw new Error('a version did not read');
  return Math.sign(comparePython(first, second));
}

describe('pythonVersion', () => {
  test('orders dev, pre, final and post releases as PEP 440 does', () => {
    const sorted = ['1.0.dev1', '1.0a1', '1.0b2', '1.0rc1', '1.0', '1.0.post1', '1.0.1'];
    for (const [index, version] of sorted.slice(1).entries())
      expect(order(sorted[index] ?? '', version)).toBe(-1);
  });

  test('pads release numbers with zeros and reads a leading v and an epoch', () => {
    expect(order('19.0', '19.0.0')).toBe(0);
    expect(order('v2.1', '2.1.0')).toBe(0);
    expect(order('1!0.1', '99.0')).toBe(1);
  });

  test('reads a local version, its parts joined by dots, dashes or underscores, and orders it as its public version', () => {
    expect(order('1.0+local-1', '1.0')).toBe(0);
    expect(order('1.0+ubuntu_2.dev', '1.0')).toBe(0);
    expect(order('1.0+abc.5', '1.0')).toBe(0);
  });

  test('reads no version from text that is not one', () => {
    expect(pythonVersion('latest')).toBeUndefined();
    expect(pythonVersion('')).toBeUndefined();
  });
});

describe('pythonSatisfies', () => {
  test('refuses every release of av for >19.0.2 when 19.0.2 is the newest', () => {
    for (const version of ['19.0.2', '19.0.1', '18.1.1', '19.0.2.post1'])
      expect(pythonSatisfies(version, '>19.0.2')).toBe(false);
    expect(pythonSatisfies('19.0.3', '>19.0.2')).toBe(true);
    expect(pythonSatisfies('19.0.2.1', '>19.0.2')).toBe(true);
  });

  test('reads ==, !=, >=, <=, < and comma-joined clauses', () => {
    expect(pythonSatisfies('19.0.2', '==19.0.2')).toBe(true);
    expect(pythonSatisfies('19.0.2', '==19.0')).toBe(false);
    expect(pythonSatisfies('19.0.2', '!=19.0.2')).toBe(false);
    expect(pythonSatisfies('2.31.0', '>=2.31,<3')).toBe(true);
    expect(pythonSatisfies('3.0', '>=2.31,<3')).toBe(false);
    expect(pythonSatisfies('2.0', '<=2.0')).toBe(true);
  });

  test('reads prefix and compatible release clauses', () => {
    expect(pythonSatisfies('1.4.9', '==1.4.*')).toBe(true);
    expect(pythonSatisfies('1.5.0', '==1.4.*')).toBe(false);
    expect(pythonSatisfies('1.5.0', '!=1.4.*')).toBe(true);
    expect(pythonSatisfies('1.4.5', '~=1.4.2')).toBe(true);
    expect(pythonSatisfies('1.5.0', '~=1.4.2')).toBe(false);
    expect(pythonSatisfies('1.9', '~=1.4')).toBe(true);
    expect(pythonSatisfies('2.0', '~=1.4')).toBe(false);
  });

  test('takes a pre-release only for a specifier that names one, and any final release for none', () => {
    expect(pythonSatisfies('20.0.0rc1', '>19.0.2')).toBe(false);
    expect(pythonSatisfies('20.0.0rc1', '>=20.0.0rc1')).toBe(true);
    expect(pythonSatisfies('19.0.2', '')).toBe(true);
  });

  test('takes a pre-release for any specifier when asked to, as pip does when only pre-releases match', () => {
    expect(pythonSatisfies('0.2.0a1', '>=0.1')).toBe(false);
    expect(pythonSatisfies('0.2.0a1', '>=0.1', true)).toBe(true);
    expect(pythonSatisfies('0.2.0a1', '', true)).toBe(true);
    expect(pythonSatisfies('0.2.0a1', '>=0.3', true)).toBe(false);
  });

  test('takes nothing for a clause it cannot read', () => {
    expect(pythonSatisfies('1.0', '>>1.0')).toBe(false);
    expect(pythonSatisfies('not a version', '>=1.0')).toBe(false);
  });
});

describe('poetrySpecifier', () => {
  test('turns caret, tilde, star and bare versions into PEP 440', () => {
    expect(poetrySpecifier('^1.2.3')).toBe('>=1.2.3,<2');
    expect(poetrySpecifier('^0.2.3')).toBe('>=0.2.3,<0.3');
    expect(poetrySpecifier('^0.0.3')).toBe('>=0.0.3,<0.0.4');
    expect(poetrySpecifier('~1.2.3')).toBe('>=1.2.3,<1.3');
    expect(poetrySpecifier('~1')).toBe('>=1,<2');
    expect(poetrySpecifier('*')).toBe('');
    expect(poetrySpecifier('19.0.2')).toBe('==19.0.2');
    expect(poetrySpecifier('>=1,<2')).toBe('>=1,<2');
  });
});
