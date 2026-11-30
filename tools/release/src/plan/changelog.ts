import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';

/** The sections of a version in the changelog, in the order Keep a Changelog lists them. */
const sections = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'] as const;

/** One section a change can go under. */
type Section = (typeof sections)[number];

/** One change file under `changes/`: the section it goes under and the lines of its entry. */
export interface Fragment {
  readonly name: string;
  readonly section: Section;
  readonly lines: readonly string[];
}

interface Group {
  readonly heading: string;
  readonly lines: string[];
}

/**
 * Drops the blank lines at the start and the end.
 * @param lines The lines.
 * @returns The lines between the first and the last that hold text.
 */
function trimmed(lines: readonly string[]): readonly string[] {
  const first = lines.findIndex((line) => line.trim() !== '');
  const last = lines.findLastIndex((line) => line.trim() !== '');
  return first === -1 ? [] : lines.slice(first, last + 1);
}

/**
 * Reads one change file: a `### <Section>` heading, then the entry.
 * @param name The file name, for the message.
 * @param text The file's text.
 * @returns The fragment, or `error_release_change_invalid`.
 */
export function fragmentOf(name: string, text: string): Result<Fragment, Problem> {
  const [first, ...rest] = text.split('\n');
  const heading = /^### (.+)$/.exec(first ?? '')?.[1];
  const section = sections.find((known) => known === heading);
  const lines = trimmed(rest);
  const invalid = (reason: string) =>
    err(problem(errors, 'error_release_change_invalid', { file: name, reason }));
  if (section === undefined)
    return invalid(
      `its first line is not one of ${sections.map((known) => `### ${known}`).join(', ')}`,
    );
  if (lines.length === 0) return invalid('it has no entry under its heading');
  if (lines.some((line) => line.startsWith('#'))) return invalid('its entry holds a heading');
  return ok({ name, section, lines });
}

/**
 * Splits the text under `## [Unreleased]` into its `###` sections.
 * @param body The lines under the heading.
 * @returns The sections, or why the text cannot be split.
 */
function groupsOf(body: readonly string[]): Result<Group[], string> {
  const groups: Group[] = [];
  for (const line of body) {
    const current = groups.at(-1);
    if (line.startsWith('### ')) groups.push({ heading: line, lines: [] });
    else if (current !== undefined) current.lines.push(line);
    else if (line.trim() !== '') return err('it holds text outside a ### section');
  }
  return ok(groups);
}

/**
 * Orders a section by Keep a Changelog, with a section it does not list last.
 * @param group The section.
 * @returns Its rank.
 */
function rankOf(group: Group): number {
  const rank = sections.findIndex((known) => group.heading === `### ${known}`);
  return rank === -1 ? sections.length : rank;
}

/**
 * Releases what is unreleased: the entries under `## [Unreleased]` and the change files go under a new `## [<version>] - <date>`, below an empty `## [Unreleased]`.
 * @param changelog The text of CHANGELOG.md.
 * @param fragments The change files, in the order their entries are listed.
 * @param version The version, such as `1.2.3`.
 * @param date The release date, as YYYY-MM-DD.
 * @returns The new text, or `error_release_changelog_invalid`.
 */
export function releasedChangelog(
  changelog: string,
  fragments: readonly Fragment[],
  version: string,
  date: string,
): Result<string, Problem> {
  const refuse = (reason: string) =>
    err(problem(errors, 'error_release_changelog_invalid', { version, reason }));
  const lines = changelog.split('\n');
  const start = lines.indexOf('## [Unreleased]');
  if (!/^\d+\.\d+\.\d+$/.test(version)) return refuse('it is not a version such as 1.2.3');
  if (lines.some((line) => line.startsWith(`## [${version}]`)))
    return refuse('that version is already released');
  if (start === -1) return refuse('it has no ## [Unreleased] heading');
  const after = lines.slice(start + 1).findIndex((line) => /^(## \[|\[[^\]]+\]: )/.test(line));
  const end = after === -1 ? lines.length : start + 1 + after;
  const grouped = groupsOf(lines.slice(start + 1, end));
  if (!grouped.ok) return refuse(grouped.error);
  const groups = grouped.value.map((group) => ({ ...group, lines: [...trimmed(group.lines)] }));
  for (const fragment of fragments) {
    const heading = `### ${fragment.section}`;
    const group = groups.find((known) => known.heading === heading);
    if (group === undefined) groups.push({ heading, lines: [...fragment.lines] });
    else group.lines.push(...fragment.lines);
  }
  const filled = groups
    .filter((group) => group.lines.length > 0)
    .toSorted((a, b) => rankOf(a) - rankOf(b));
  if (filled.length === 0) return refuse('nothing is unreleased');
  const released = filled.flatMap((group) => [group.heading, '', ...group.lines, '']);
  const top = lines.slice(0, start + 1);
  return ok(
    [...top, '', `## [${version}] - ${date}`, '', ...released, ...lines.slice(end)].join('\n'),
  );
}
