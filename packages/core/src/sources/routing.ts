/** The prefix of a label that names the project an item belongs to, as in svc:api; routing matches it to a project's name or alias. */
export const projectLabel = 'svc:';

/** The prefix of a label that names the project an item falls back to when no label or text routes it, as in default:api. */
export const defaultLabel = 'default:';

/** How a feeder names the project of each place it found something in: a map from a place, case aside, to a project name or alias, and the project an item with no place falls back to. */
export interface Placement {
  readonly places: Readonly<Record<string, string>>;
  readonly defaultProject?: string | undefined;
}

/**
 * The last path segment of a place, lower case, as in api for acme/api.
 * @param place The place.
 * @returns The segment.
 */
function lastSegment(place: string): string {
  const lowered = place.trim().toLowerCase();
  return lowered.slice(lowered.lastIndexOf('/') + 1) || lowered;
}

/**
 * Builds the routing labels of an item from the places it names: each place becomes a svc: label with the project the map gives it, matched case aside, then by its last path segment, else with its own last path segment; the default project becomes a default: label.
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
    .map(
      (place) =>
        map.get(place.trim().toLowerCase()) ?? map.get(lastSegment(place)) ?? lastSegment(place),
    )
    .map((project) => `${projectLabel}${project}`);
  const fallback =
    placement.defaultProject === undefined ? [] : [`${defaultLabel}${placement.defaultProject}`];
  return [...new Set([...named, ...fallback])];
}
