import { describe, expect, test } from 'bun:test';
import { releaseNotes, type MergedCard, type ShippedCard } from '../../src/handlers/releases';

const first = 'a'.repeat(40);
const second = 'b'.repeat(40);
const third = 'c'.repeat(40);

/**
 * Builds a merged card as the releases route reads it.
 * @param runId The run's id.
 * @param mergedAt When its pull request merged.
 * @param breaking Whether its plan says it breaks existing use.
 * @returns The merged card.
 */
function card(runId: string, mergedAt: string, breaking = false): MergedCard {
  return {
    runId,
    why: `Card ${runId}`,
    card: { key: null, url: 'https://tracker.example.com/acme/1' },
    pull: { number: 1, url: 'https://github.com/octo/example/pull/1' },
    mergedAt,
    changed: 'Stop the button from submitting twice.',
    impact: { risk: 'low', reason: 'Only the click handler changes.' },
    breaking,
    migration: breaking ? 'Rename the submit option to send.' : null,
  };
}

/**
 * Builds the word a card's deploy wait heard when its fix went live.
 * @param runId The run's id.
 * @param fleets The fleets and the commits they ran.
 * @param environment Where it went live.
 * @returns The shipped card.
 */
function shipped(
  runId: string,
  fleets: ShippedCard['fleets'],
  environment = 'production',
): ShippedCard {
  return { runId, environment, fleets };
}

const ids = (notes: readonly { readonly runId: string }[]) => notes.map((note) => note.runId);

describe('releaseNotes', () => {
  test('puts each card in the release its fix went live with, the newest release first', () => {
    const releases = releaseNotes(
      [
        shipped('one', [{ fleet: 'web', commit: first, deployedAt: '2026-03-01T10:00:00Z' }]),
        shipped('two', [{ fleet: 'web', commit: second, deployedAt: '2026-03-05T10:00:00Z' }]),
      ],
      [card('one', '2026-02-28T09:00:00Z'), card('two', '2026-03-04T09:00:00Z')],
      undefined,
    );
    expect(
      releases.map((release) => ({ commit: release.commit, notes: ids(release.notes) })),
    ).toEqual([
      { commit: second, notes: ['two'] },
      { commit: first, notes: ['one'] },
    ]);
    expect(releases[0]).toMatchObject({
      environment: 'production',
      deployedAt: '2026-03-05T10:00:00.000Z',
    });
  });

  test('puts a card merged with no live word in the first release deployed after its merge, and one merged after the newest release in none', () => {
    const releases = releaseNotes(
      [
        shipped('one', [{ fleet: 'web', commit: first, deployedAt: '2026-03-01T10:00:00Z' }]),
        shipped('two', [{ fleet: 'web', commit: second, deployedAt: '2026-03-05T10:00:00Z' }]),
      ],
      [
        card('one', '2026-02-28T09:00:00Z'),
        card('two', '2026-03-04T09:00:00Z'),
        card('quiet', '2026-03-02T09:00:00Z'),
        card('early', '2026-02-01T09:00:00Z'),
        card('later', '2026-03-06T09:00:00Z'),
      ],
      undefined,
    );
    expect(releases.map((release) => ids(release.notes))).toEqual([
      ['quiet', 'two'],
      ['early', 'one'],
    ]);
  });

  test('lists breaking changes first, then each change by its merge time', () => {
    const [release] = releaseNotes(
      [shipped('plain', [{ fleet: 'web', commit: first, deployedAt: '2026-03-01T10:00:00Z' }])],
      [
        card('plain', '2026-02-20T09:00:00Z'),
        card('late-break', '2026-02-27T09:00:00Z', true),
        card('early-break', '2026-02-21T09:00:00Z', true),
        card('other', '2026-02-19T09:00:00Z'),
      ],
      undefined,
    );
    expect(ids(release?.notes ?? [])).toEqual(['early-break', 'late-break', 'other', 'plain']);
  });

  test('makes one release of a commit seen on several fleets, at its first deploy, and files a card under the fleet that took its fix last', () => {
    const releases = releaseNotes(
      [
        shipped('one', [
          { fleet: 'web', commit: first, deployedAt: '2026-03-01T10:00:00Z' },
          { fleet: 'jobs', commit: second, deployedAt: '2026-03-02T10:00:00Z' },
        ]),
        shipped('two', [{ fleet: 'web', commit: second, deployedAt: '2026-03-01T12:00:00Z' }]),
      ],
      [card('one', '2026-02-28T09:00:00Z'), card('two', '2026-03-01T11:00:00Z')],
      undefined,
    );
    expect(
      releases.map((release) => ({
        commit: release.commit,
        deployedAt: release.deployedAt,
        notes: ids(release.notes),
      })),
    ).toEqual([
      { commit: second, deployedAt: '2026-03-01T12:00:00.000Z', notes: ['one', 'two'] },
      { commit: first, deployedAt: '2026-03-01T10:00:00.000Z', notes: [] },
    ]);
  });

  test('keeps only the environment asked for, where a card merged before its release counts even when it went live elsewhere', () => {
    const releases = releaseNotes(
      [
        shipped('one', [{ fleet: 'web', commit: first, deployedAt: '2026-03-01T10:00:00Z' }]),
        shipped(
          'two',
          [{ fleet: 'web', commit: third, deployedAt: '2026-03-01T11:00:00Z' }],
          'staging',
        ),
      ],
      [card('one', '2026-02-28T09:00:00Z'), card('two', '2026-02-28T10:00:00Z')],
      'staging',
    );
    expect(
      releases.map((release) => ({
        environment: release.environment,
        commit: release.commit,
        notes: ids(release.notes),
      })),
    ).toEqual([{ environment: 'staging', commit: third, notes: ['one', 'two'] }]);
  });
});
