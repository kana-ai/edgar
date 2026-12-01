import { describe, expect, it } from 'bun:test';
import { Releases } from '../../src/wire/releases';

/**
 * Parses a page holding one release with a given commit.
 * @param commit The release's commit.
 * @returns Whether the page parses.
 */
function parses(commit: string): boolean {
  const release = {
    environment: 'production',
    commit,
    deployedAt: '2026-01-01T10:00:00.000Z',
    notes: [],
  };
  return Releases.safeParse({ releases: [release], nextCursor: null }).success;
}

describe('Releases', () => {
  it('takes a full sha or the short id a deployer recorded, from 7 to 40 hex characters', () => {
    expect([
      parses('a1b2c3d'),
      parses('a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'),
      parses('a1b2c3'),
      parses('a1b2c3d4e5f60718293a4b5c6d7e8f90123456789'),
      parses('A1B2C3D'),
    ]).toEqual([true, true, false, false, false]);
  });
});
