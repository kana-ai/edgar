/** A hunk header of a unified diff, with the first line it covers in the new file. */
const hunkPattern = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Where a diff is while it is read: the file it is in, and the next line number of the new file, 0 before the file's first hunk. */
interface Place {
  path: string | undefined;
  line: number;
}

/**
 * Moves the place on by one line of a file's header, which names the file and starts it over before its hunks.
 * @param place The place.
 * @param text The line.
 * @returns True when the line was a header line.
 */
function header(place: Place, text: string): boolean {
  const opened = /^diff --git a\/.+ b\/(.+)$/.exec(text);
  if (opened !== null) {
    place.path = opened[1];
    place.line = 0;
    return true;
  }
  if (place.line !== 0) return false;
  if (text.startsWith('+++ ')) place.path = /^\+\+\+ b\/(.+)$/.exec(text)?.[1];
  return text.startsWith('+++ ') || text.startsWith('--- ');
}

/**
 * Reads which lines of each file a unified diff adds, by their line number in the new file; a deleted file adds none.
 * @param diff The diff, as git prints it.
 * @returns The added line numbers by path.
 */
export function addedLines(diff: string): ReadonlyMap<string, ReadonlySet<number>> {
  const added = new Map<string, Set<number>>();
  const place: Place = { path: undefined, line: 0 };
  for (const text of diff.split('\n')) {
    if (header(place, text)) continue;
    const hunk = hunkPattern.exec(text);
    if (hunk !== null) {
      place.line = Number(hunk[1]);
      continue;
    }
    const { path, line } = place;
    if (path === undefined || line === 0) continue;
    if (text.startsWith('+')) added.set(path, (added.get(path) ?? new Set()).add(line));
    if (text.startsWith('+') || text.startsWith(' ')) place.line += 1;
  }
  return added;
}
