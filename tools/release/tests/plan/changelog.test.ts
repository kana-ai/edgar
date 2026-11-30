import { describe, expect, test } from 'bun:test';
import { fragmentOf, releasedChangelog, type Fragment } from '../../src/plan/changelog';

const head = ['# Changelog', '', 'Notable changes.', '', '## [Unreleased]', ''].join('\n');

const older = ['## [0.1.0] - 2026-11-29', '', '### Added', '', '- The first release.', ''].join(
  '\n',
);

/**
 * Reads a change file that must parse.
 * @param name Its file name.
 * @param text Its text.
 * @returns The fragment.
 */
function parsed(name: string, text: string): Fragment {
  const fragment = fragmentOf(name, text);
  if (!fragment.ok) throw new Error(`${name} did not parse: ${fragment.error.code}`);
  return fragment.value;
}

describe('fragmentOf', () => {
  test('reads the section from the heading and keeps the entry lines', () => {
    expect(fragmentOf('a.md', '### Fixed\n\n- A fix.\n  More of it.\n\n')).toEqual({
      ok: true,
      value: { name: 'a.md', section: 'Fixed', lines: ['- A fix.', '  More of it.'] },
    });
  });

  test('refuses a file without a known section heading, an empty entry, or a heading inside the entry', () => {
    const texts = [
      '- A fix with no heading.\n',
      '### Fixes\n\n- A section that does not exist.\n',
      '## Fixed\n\n- The wrong heading level.\n',
      '### Fixed\n\n\n',
      '### Fixed\n\n- A fix.\n\n## [9.9.9]\n',
    ];
    for (const text of texts) {
      const refused = fragmentOf('a.md', text);
      expect(refused.ok ? undefined : refused.error.code).toBe('error_release_change_invalid');
    }
  });
});

describe('releasedChangelog', () => {
  const fixed = parsed('b-fix.md', '### Fixed\n\n- A fix.\n');
  const added = parsed('a-feature.md', '### Added\n\n- A feature.\n');
  const security = parsed('c-guard.md', '### Security\n\n- A guard.\n');

  test('names the version and date, puts each change under its section in the standard order, and leaves an empty Unreleased', () => {
    const released = releasedChangelog(
      `${head}\n${older}`,
      [fixed, security, added],
      '0.2.0',
      '2026-12-01',
    );
    expect(released).toEqual({
      ok: true,
      value: [
        head,
        '## [0.2.0] - 2026-12-01',
        '',
        '### Added',
        '',
        '- A feature.',
        '',
        '### Fixed',
        '',
        '- A fix.',
        '',
        '### Security',
        '',
        '- A guard.',
        '',
        older,
      ].join('\n'),
    });
  });

  test('adds the changes after the entries already under Unreleased, and keeps a section it does not know last', () => {
    const unreleased = [
      '### Not yet built',
      '',
      '- Something later.',
      '',
      '### Fixed',
      '',
      '- An old fix.',
      '',
      '',
    ].join('\n');
    const released = releasedChangelog(
      `${head}${unreleased}${older}`,
      [fixed, added],
      '0.2.0',
      '2026-12-01',
    );
    expect(released.ok ? released.value : released.error.code).toBe(
      [
        head,
        '## [0.2.0] - 2026-12-01',
        '',
        '### Added',
        '',
        '- A feature.',
        '',
        '### Fixed',
        '',
        '- An old fix.',
        '- A fix.',
        '',
        '### Not yet built',
        '',
        '- Something later.',
        '',
        older,
      ].join('\n'),
    );
  });

  test('stops at the link references when Unreleased is the last version', () => {
    const released = releasedChangelog(
      `${head}\n[0.1.0]: https://example.com/0.1.0\n`,
      [fixed],
      '0.2.0',
      '2026-12-01',
    );
    expect(released.ok ? released.value : released.error.code).toBe(
      `${head}\n## [0.2.0] - 2026-12-01\n\n### Fixed\n\n- A fix.\n\n[0.1.0]: https://example.com/0.1.0\n`,
    );
  });

  test('refuses a version that is not semantic, one already released, a changelog without Unreleased, an empty release, and text outside a section', () => {
    const cases: readonly (readonly [string, readonly Fragment[], string])[] = [
      [`${head}\n${older}`, [fixed], 'v0.2.0'],
      [`${head}\n${older}`, [fixed], '0.1.0'],
      [`# Changelog\n\n${older}`, [fixed], '0.2.0'],
      [`${head}\n### Added\n\n${older}`, [], '0.2.0'],
      [`${head}\nA line outside any section.\n\n${older}`, [fixed], '0.2.0'],
    ];
    for (const [changelog, fragments, version] of cases) {
      const refused = releasedChangelog(changelog, fragments, version, '2026-12-01');
      expect(refused.ok ? undefined : refused.error.code).toBe('error_release_changelog_invalid');
    }
  });
});
