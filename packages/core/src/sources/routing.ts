import { z } from 'zod';

/** The prefix of a label that names the project an item belongs to, as in svc:api; routing matches it to a project's name or alias. */
export const projectLabel = 'svc:';

/** The prefix of a label that names the project an item falls back to when no label or text routes it, as in default:api. */
export const defaultLabel = 'default:';

/** A project's name or alias, as an extension's options name it. */
export const projectName = z
  .string()
  .trim()
  .min(1)
  .max(80, 'keep a project name or alias to 80 characters');

/** How a feeder names the project of each place it found something in: a map from a place, case aside, to a project name or alias, and the project an item with no place falls back to. */
export interface Placement {
  readonly places: Readonly<Record<string, string>>;
  readonly defaultProject?: string | undefined;
}

/**
 * A place's name without what changes from one build or change to the next, lower case: an image's tag or digest, and a pull request's #number, as in acme/api for acme/api:1.2 or acme/api#12.
 * @param place The place.
 * @returns The bare name.
 */
export function bareName(place: string): string {
  return place
    .trim()
    .toLowerCase()
    .replace(/@sha256:[0-9a-f]+$/, '')
    .replace(/(^|\/)([^/:@]+):[^/:@]+$/, '$1$2')
    .replace(/#\d+$/, '');
}

/**
 * The last path segment of a bare name, as in api for acme/api.
 * @param bare The bare name.
 * @returns The segment.
 */
function lastSegment(bare: string): string {
  return bare.slice(bare.lastIndexOf('/') + 1) || bare;
}

/**
 * Names what one change fixes, the same way for every scanner, so findings two scanners wrote about one dependency match: the last path segment of the place's bare name, the package's ecosystem and its name, lower case, as in api|npm|tar for acme/api and the npm package tar, which never matches the Debian package tar in the same place.
 * @param place The repository or image the package is in.
 * @param ecosystem The package's ecosystem, as Dependabot names it, such as npm or pip.
 * @param name The package's name, without its version.
 * @returns The fix target, or undefined when any part is blank.
 */
export function fixTarget(place: string, ecosystem: string, name: string): string | undefined {
  const parts = [lastSegment(bareName(place)), ecosystem, name].map((part) =>
    part.trim().toLowerCase(),
  );
  return parts.some((part) => part === '') ? undefined : parts.join('|');
}

/**
 * The project a map gives a place: by its whole name, then its bare name, then the last path segment of that, case aside; else that segment itself.
 * @param place The place.
 * @param map The places to projects, keys in lower case.
 * @returns The project name or alias.
 */
function projectOf(place: string, map: ReadonlyMap<string, string>): string {
  const bare = bareName(place);
  const segment = lastSegment(bare);
  return map.get(place.trim().toLowerCase()) ?? map.get(bare) ?? map.get(segment) ?? segment;
}

/**
 * Builds the routing labels of an item from the places it names: each place becomes a svc: label with the project the map gives it, matched case aside by its whole name, then without an image tag or digest or a pull request number, then by the last path segment of that, else with that segment itself; the default project becomes a default: label.
 * @param places The repositories, images or other resources the item names.
 * @param placement The map of places to projects and the default project.
 * @returns The labels, each once.
 */
export function placeLabels(places: readonly string[], placement: Placement): readonly string[] {
  const map = new Map(
    Object.entries(placement.places).map(([place, project]) => [
      place.trim().toLowerCase(),
      project,
    ]),
  );
  const named = places
    .filter((place) => place.trim() !== '')
    .map((place) => `${projectLabel}${projectOf(place, map)}`);
  const fallback =
    placement.defaultProject === undefined ? [] : [`${defaultLabel}${placement.defaultProject}`];
  return [...new Set([...named, ...fallback])];
}

/** The longest project name or alias, so a longer label names no project and is cut in an item id. */
const projectLimit = 80;

/**
 * The project a place labels, as the id of an item a scanner splits by project holds it: lower case, cut to the longest project name.
 * @param place The repository, image or other resource.
 * @param places The map of places to projects.
 * @returns The project, or undefined for an empty place.
 */
export function placedProject(place: string, places: Placement['places']): string | undefined {
  const [label] = placeLabels([place], { places });
  return label?.slice(projectLabel.length).toLowerCase().slice(0, projectLimit);
}
