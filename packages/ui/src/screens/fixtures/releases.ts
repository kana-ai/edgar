import type { Release, ReleaseNoteRow, ReleasesData } from '#ui/screens/releases/index';

const note = (overrides: Partial<ReleaseNoteRow>): ReleaseNoteRow => ({
  key: 'run-1',
  why: 'Add an Export button to the runs table',
  card: { label: 'OCT-212', href: 'https://example.com/acme/issue/OCT-212' },
  pull: { label: '#418', href: 'https://github.com/octo/example/pull/418' },
  merged: 'Yesterday 14:02',
  changed: 'The runs table gains an Export button that saves the page shown as a CSV file.',
  impact: 'Low risk: Only adds a button; nothing that exists moves.',
  breaking: false,
  ...overrides,
});

const release = (overrides: Partial<Release>): Release => ({
  key: 'production:4f1c2a9',
  commit: { short: '4f1c2a9', full: '4f1c2a90d6b84e1f9a3c5e7d2b0f6a8c1e3d5b7a' },
  environment: 'production',
  deployed: '09:44',
  summary: '3 cards, 1 breaking',
  notes: [],
  ...overrides,
});

/** Three releases: one with a breaking change and a long change, one plain, one that shipped no card. */
export const RELEASES: ReleasesData = {
  releases: [
    release({
      notes: [
        note({
          key: 'run-2',
          why: 'Rename the cost limit to spend',
          card: { label: 'OCT-205', href: 'https://example.com/acme/issue/OCT-205' },
          pull: { label: '#411', href: 'https://github.com/octo/example/pull/411' },
          breaking: true,
          changed: [
            'The [limits] table reads spend in place of cost.',
            'edgard refuses a file that still sets cost, and names the line.',
            'edgar doctor shows the line to change.',
            'The settings screen shows the new name.',
          ].join('\n'),
          impact: 'High risk: Every workspace that sets a cost limit must change its file.',
          migration: 'Rename cost to spend under [limits] in edgar.toml, then restart edgard.',
        }),
        note({}),
        note({
          key: 'run-3',
          why: 'Keep the sidebar folded after a reload',
          card: { label: 'OCT-198', href: 'https://example.com/acme/issue/OCT-198' },
          pull: { label: '#402', href: 'https://github.com/octo/example/pull/402' },
          changed: undefined,
          impact: undefined,
        }),
      ],
    }),
    release({
      key: 'staging:9b0e7d1',
      commit: { short: '9b0e7d1', full: '9b0e7d13a5c7e9f1b3d5a7c9e1f3b5d7a9c1e3f5' },
      environment: 'staging',
      deployed: 'Nov 3 08:30',
      summary: '1 card',
      notes: [note({ key: 'run-4', why: 'Show the run id in the run header' })],
    }),
    release({
      key: 'production:1d3f5b7',
      commit: { short: '1d3f5b7', full: '1d3f5b79e1c3a5f7d9b1e3c5a7f9d1b3e5c7a9f1' },
      deployed: 'Oct 29 17:10',
      summary: 'No cards',
    }),
  ],
};
