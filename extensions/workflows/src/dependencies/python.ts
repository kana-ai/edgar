/** A Python version as PEP 440 orders it: epoch, release numbers, and the pre, post and dev parts, each absent when the version has none. */
interface PythonVersion {
  readonly epoch: number;
  readonly release: readonly number[];
  readonly pre: readonly [number, number] | undefined;
  readonly post: number | undefined;
  readonly dev: number | undefined;
}

/** How each pre-release spelling ranks: alpha, then beta, then release candidate. */
const preRanks: Readonly<Record<string, number>> = {
  a: 0,
  alpha: 0,
  b: 1,
  beta: 1,
  c: 2,
  rc: 2,
  pre: 2,
  preview: 2,
};

/** The forms of a PEP 440 version, with an optional leading v and a local part after `+`, its parts joined by dots, dashes or underscores. */
const versionPattern =
  /^v?(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(a|alpha|b|beta|c|rc|pre|preview)[-_.]?(\d*))?(?:-(\d+)|[-_.]?(?:post|rev|r)[-_.]?(\d*))?(?:[-_.]?dev[-_.]?(\d*))?(?:\+[a-z0-9]+(?:[-_.][a-z0-9]+)*)?$/;

/**
 * Reads a Python version as PEP 440 spells it.
 * @param text The version.
 * @returns The version, or undefined when it is not one.
 */
export function pythonVersion(text: string): PythonVersion | undefined {
  const found = versionPattern.exec(text.trim().toLowerCase());
  if (found === null) return undefined;
  const [, epoch, release = '0', preName, preNumber, postDash, postNumber, devNumber] = found;
  const post = postDash ?? postNumber;
  return {
    epoch: Number(epoch ?? 0),
    release: release.split('.').map(Number),
    pre: preName === undefined ? undefined : [preRanks[preName] ?? 0, Number(preNumber ?? 0)],
    post: post === undefined ? undefined : Number(post),
    dev: devNumber === undefined ? undefined : Number(devNumber),
  };
}

/**
 * Spells a Python version one way for every way PEP 440 lets it be written, its trailing zeros and local part left out, so a file's version finds the release it belongs to.
 * @param text The version.
 * @returns The key, or undefined when it is not a version.
 */
export function pythonKey(text: string): string | undefined {
  const read = pythonVersion(text);
  if (read === undefined) return undefined;
  const release = [...read.release];
  while (release.length > 1 && release.at(-1) === 0) release.pop();
  return JSON.stringify([
    read.epoch,
    release,
    read.pre ?? null,
    read.post ?? null,
    read.dev ?? null,
  ]);
}

/**
 * Compares two lists of numbers, the shorter padded with zeros.
 * @param left One list.
 * @param right The other.
 * @returns Below zero, zero or above zero.
 */
function compareNumbers(left: readonly number[], right: readonly number[]): number {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * The sort key of a version's pre, post and dev parts: a dev release of a final version sorts before its pre-releases, a final version after them.
 * @param version The version.
 * @returns The key.
 */
function phase(version: PythonVersion): readonly number[] {
  const { pre, post, dev } = version;
  const preKey =
    pre !== undefined
      ? [pre[0], pre[1]]
      : post === undefined && dev !== undefined
        ? [-1, 0]
        : [Number.MAX_SAFE_INTEGER, 0];
  return [...preKey, post ?? -1, dev ?? Number.MAX_SAFE_INTEGER];
}

/**
 * Orders two Python versions as PEP 440 does.
 * @param left One version.
 * @param right The other.
 * @returns Below zero when left is older, zero when they are equal, above zero when it is newer.
 */
export function comparePython(left: PythonVersion, right: PythonVersion): number {
  if (left.epoch !== right.epoch) return left.epoch - right.epoch;
  const release = compareNumbers(left.release, right.release);
  if (release !== 0) return release;
  return compareNumbers(phase(left), phase(right));
}

/**
 * Tells whether a version is a pre-release or a dev release, which a specifier selects only when it names one itself.
 * @param version The version.
 * @returns True for a pre-release or a dev release.
 */
export function pythonPrerelease(version: PythonVersion): boolean {
  return version.pre !== undefined || version.dev !== undefined;
}

/** One clause of a PEP 440 specifier: its operator and its version, with a trailing `.*` kept. */
const clausePattern = /^(===|==|!=|~=|>=|<=|>|<)\s*([A-Za-z0-9.!+_*-]+)$/;

/**
 * Tells whether a version matches a prefix clause such as `==1.2.*`.
 * @param version The version.
 * @param prefix The release numbers before the star.
 * @returns True when the release starts with them.
 */
function prefixed(version: PythonVersion, prefix: PythonVersion): boolean {
  return (
    version.epoch === prefix.epoch &&
    prefix.release.every((number, index) => (version.release[index] ?? 0) === number)
  );
}

/**
 * Tells whether a version satisfies a compatible release clause such as `~=1.4.2`: at least that version, with the same release numbers but the last.
 * @param version The version.
 * @param bound The clause's version.
 * @returns True when it satisfies the clause.
 */
function compatible(version: PythonVersion, bound: PythonVersion): boolean {
  if (bound.release.length < 2 || comparePython(version, bound) < 0) return false;
  return prefixed(version, { ...bound, release: bound.release.slice(0, -1) });
}

/**
 * Tells whether a version is a post release of a bound that is none, which `>` leaves out.
 * @param version The version.
 * @param bound The clause's version.
 * @returns True for a post release of the bound's own version.
 */
function postOf(version: PythonVersion, bound: PythonVersion): boolean {
  return (
    bound.post === undefined &&
    version.post !== undefined &&
    compareNumbers(version.release, bound.release) === 0
  );
}

/**
 * Tells whether a version satisfies one clause of a specifier; `>` leaves out a post release of its own version, as PEP 440 says.
 * @param version The version, as text and read.
 * @param clause The clause.
 * @returns True when it satisfies the clause, false for a clause that cannot be read.
 */
function clauseHolds(version: { text: string; read: PythonVersion }, clause: string): boolean {
  const found = clausePattern.exec(clause.trim());
  if (found === null) return false;
  const [, operator = '', written = ''] = found;
  if (operator === '===') return version.text === written;
  const star = written.endsWith('.*');
  const bound = pythonVersion(star ? written.slice(0, -2) : written);
  if (bound === undefined) return false;
  const order = comparePython(version.read, bound);
  switch (operator) {
    case '==':
      return star ? prefixed(version.read, bound) : order === 0;
    case '!=':
      return star ? !prefixed(version.read, bound) : order !== 0;
    case '~=':
      return compatible(version.read, bound);
    case '>=':
      return order >= 0;
    case '<=':
      return order <= 0;
    case '>':
      return order > 0 && !postOf(version.read, bound);
    default:
      return order < 0;
  }
}

/**
 * Tells whether a Python version satisfies a PEP 440 specifier, its clauses joined by commas; an empty specifier takes any version, and a pre-release only one that names a pre-release itself, unless pre-releases are allowed, as pip and uv allow them when no final release matches.
 * @param text The version.
 * @param specifier The specifier.
 * @param prereleases Whether any pre-release may satisfy it.
 * @returns True when it satisfies every clause.
 */
export function pythonSatisfies(text: string, specifier: string, prereleases = false): boolean {
  const read = pythonVersion(text);
  if (read === undefined) return false;
  const clauses = specifier.split(',').filter((clause) => clause.trim() !== '');
  const namesPre = clauses.some((clause) => {
    const named = pythonVersion(clause.replace(/^[\s=!~<>]+/, '').replace(/\.\*$/, ''));
    return named !== undefined && pythonPrerelease(named);
  });
  if (pythonPrerelease(read) && !namesPre && !prereleases) return false;
  return clauses.every((clause) => clauseHolds({ text, read }, clause));
}

/**
 * Reads the bound a caret or tilde range of a Python project file sets, as Poetry writes them: `^1.2.3` takes up to the next change of its first non-zero number, `~1.2.3` up to the next minor version, and a bare version only itself.
 * @param written The range as written.
 * @returns The PEP 440 specifier, or the text as it was when it is one already.
 */
export function poetrySpecifier(written: string): string {
  const text = written.trim();
  if (text === '*' || text === '') return '';
  const found = /^([~^])\s*(\d+(?:\.\d+)*)$/.exec(text);
  if (found === null) return /^\d/.test(text) ? `==${text}` : text;
  const [, sign = '', version = ''] = found;
  const numbers = version.split('.').map(Number);
  const place =
    sign === '~'
      ? Math.min(1, numbers.length - 1)
      : Math.max(
          0,
          numbers.findIndex((number) => number !== 0),
        );
  const upper = [...numbers.slice(0, place), (numbers[place] ?? 0) + 1];
  return `>=${version},<${upper.join('.')}`;
}
