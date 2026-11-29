import { ReleaseNote, Releases } from '@edgar/contracts';
import type { z } from 'zod';

/** The commit every release fixture ran. */
export const commit = '0123456789abcdef0123456789abcdef01234567';

/**
 * Builds one card of a release's notes as edgard sends it.
 * @param overrides The fields that differ from a merged card that breaks nothing.
 * @returns The parsed note.
 */
export function releaseNote(overrides: Partial<z.input<typeof ReleaseNote>> = {}) {
  return ReleaseNote.parse({
    runId: '00000000-0000-4000-8000-000000000011',
    why: 'Add the export button',
    card: { key: 'OCT-12', url: 'https://linear.app/acme/issue/OCT-12' },
    pull: { number: 42, url: 'https://github.com/octo/example/pull/42' },
    mergedAt: '2026-11-27T13:02:00Z',
    changed: 'The runs table gains an Export button that saves the page as CSV.',
    impact: { risk: 'low', reason: 'Only adds a button.' },
    breaking: false,
    migration: null,
    ...overrides,
  });
}

/**
 * Builds one page of releases as edgard sends it.
 * @param releases The releases, each with its notes.
 * @param nextCursor The cursor of the page after it.
 * @returns The parsed page.
 */
export function releasePage(
  releases: readonly Partial<z.input<typeof Releases>['releases'][number]>[],
  nextCursor: string | null = null,
) {
  return Releases.parse({
    releases: releases.map((release) => ({
      environment: 'production',
      commit,
      deployedAt: '2026-11-28T08:44:00Z',
      notes: [releaseNote()],
      ...release,
    })),
    nextCursor,
  });
}
