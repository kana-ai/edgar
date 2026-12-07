import { comparePython, pythonPrerelease, pythonSatisfies, pythonVersion } from './python';

/** The package ecosystems whose manifests the dependency check reads. */
export type Ecosystem = 'python' | 'node' | 'go' | 'rust';

/** One release a registry lists: its version, and whether it was withdrawn, which a range then never selects. */
export interface Release {
  readonly version: string;
  readonly yanked: boolean;
}

/** One comparator of a semantic version range: an operator, then a version whose parts may be wildcards. */
const comparator = String.raw`(?:[~^]|[<>]=?|=)?\s*v?(?:\d+|[xX*])(?:\.(?:\d+|[xX*])){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?`;

/** A whole semantic version range: comparators joined by spaces, `||` or a hyphen. */
const rangePattern = new RegExp(
  String.raw`^\s*${comparator}(?:\s*(?:\|\||\s-\s|\s)\s*${comparator})*\s*$`,
);

/**
 * Tells whether text is a semantic version range, which the runtime's semver then reads; it reads any other text as a range that takes everything, so nothing else reaches it.
 * @param range The range.
 * @returns True for a range.
 */
export function semverRange(range: string): boolean {
  return range.trim() === '' || rangePattern.test(range);
}

/**
 * Turns a Cargo version requirement into a semantic version range: a bare version means a caret, and commas join comparators that must all hold.
 * @param requirement The requirement as Cargo.toml writes it.
 * @returns The range.
 */
function cargoRange(requirement: string): string {
  return requirement
    .split(',')
    .map((part) => part.trim())
    .map((part) => (/^\d/.test(part) ? `^${part}` : part))
    .join(' ');
}

/**
 * Tells whether a version satisfies a semantic version range, never a range that cannot be read.
 * @param version The version.
 * @param range The range.
 * @returns True when it satisfies the range.
 */
function semverSatisfies(version: string, range: string): boolean {
  return semverRange(range) && Bun.semver.satisfies(version, range.trim() === '' ? '*' : range);
}

/**
 * Tells whether a release satisfies what a manifest asks of its ecosystem: a PEP 440 specifier, a semantic version range, a Cargo requirement, or a Go module's exact version.
 * @param ecosystem The ecosystem.
 * @param release The release.
 * @param specifier What the manifest asks.
 * @param prereleases Whether any Python pre-release may satisfy it, as pip and uv allow when no final release matches.
 * @returns True when the release satisfies it; a withdrawn release only an exact pin.
 */
export function satisfies(
  ecosystem: Ecosystem,
  release: Release,
  specifier: string,
  prereleases = false,
): boolean {
  const { version, yanked } = release;
  switch (ecosystem) {
    case 'python':
      return (
        (!yanked || /^\s*===?/.test(specifier)) && pythonSatisfies(version, specifier, prereleases)
      );
    case 'node':
      return semverSatisfies(version, specifier);
    case 'rust':
      return !yanked && semverSatisfies(version, cargoRange(specifier));
    case 'go':
      return version === specifier;
    default:
      ecosystem satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Finds the newest final release a registry lists, leaving out withdrawn releases and pre-releases.
 * @param ecosystem The ecosystem, which says how its versions order.
 * @param releases The releases.
 * @returns The newest version, or undefined when there is none.
 */
export function newest(ecosystem: Ecosystem, releases: readonly Release[]): string | undefined {
  if (ecosystem === 'python') {
    const read = releases.flatMap((release) => {
      const version = release.yanked ? undefined : pythonVersion(release.version);
      return version === undefined || pythonPrerelease(version) ? [] : [{ release, version }];
    });
    read.sort((left, right) => comparePython(right.version, left.version));
    return read[0]?.release.version;
  }
  const finals = releases.filter(
    (release) => !release.yanked && /^v?\d+\.\d+\.\d+(?:\+[0-9A-Za-z.-]+)?$/.test(release.version),
  );
  finals.sort((left, right) => Bun.semver.order(right.version, left.version));
  return finals[0]?.version;
}
