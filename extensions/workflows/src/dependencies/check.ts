import { ok, problem, type CallFailure, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';
import type { CardPorts, SlotFacts } from '../shared/ports';
import { addedLines } from './diff';
import { changedRequirements, isManifest, type Requirement } from './manifests';
import { listed, probed, registryTitle, type Listing } from './registries';
import { newest, satisfies } from './versions';

/** The ports the dependency check reads the change and asks the registries through. */
type CheckPorts = Pick<CardPorts, 'tree' | 'read' | 'registry'>;

/**
 * Reads the requirements the change's added manifest lines ask for, each package and specifier once.
 * @param ports The ports.
 * @param slot The run's checkout.
 * @param signal Stops the read of the tree.
 * @returns The requirements, or the failure to read the change.
 */
async function requirementsOf(
  ports: CheckPorts,
  slot: SlotFacts,
  signal: AbortSignal,
): Promise<Result<readonly Requirement[], CallFailure>> {
  const tree = await ports.tree(slot, signal);
  if (!tree.ok) return tree;
  const found = new Map<string, Requirement>();
  for (const [path, added] of addedLines(tree.value.text)) {
    if (!isManifest(path)) continue;
    const read = await ports.read(slot, path);
    if (!read.ok) return read;
    if (read.value === null) continue;
    const text = new TextDecoder().decode(read.value);
    for (const requirement of changedRequirements(path, text, added))
      found.set(JSON.stringify(requirement), requirement);
  }
  return ok([...found.values()]);
}

/**
 * Says why no release satisfies a requirement: the package, what it asks, the registry and the newest release there.
 * @param requirement The requirement.
 * @param latest The newest final release, if the registry has one.
 * @returns The sentence.
 */
function unresolvedFact(requirement: Requirement, latest: string | undefined): string {
  const { ecosystem, name, specifier } = requirement;
  const asks = specifier === '' ? 'any version' : specifier;
  const newestText =
    latest === undefined ? 'it lists no release' : `its newest release is ${latest}`;
  return `${name} ${asks}: no release in ${registryTitle(ecosystem)} matches, and ${newestText}.`;
}

/**
 * Judges one requirement against its registry's listing: a package the registry does not know is not judged, since it may come from a private registry; one with a release that satisfies it holds; a version no listing shows is asked about on its own.
 * @param ports The ports.
 * @param requirement The requirement.
 * @param listing The registry's listing of its package.
 * @param signal Stops the call.
 * @returns Why it does not resolve, undefined when it does or is not judged, or the failure.
 */
async function judged(
  ports: CheckPorts,
  requirement: Requirement,
  listing: Listing,
  signal: AbortSignal,
): Promise<Result<string | undefined, CallFailure>> {
  if (!listing.known) return ok(undefined);
  const { ecosystem, name, specifier } = requirement;
  if (listing.releases.some((release) => satisfies(ecosystem, release, specifier)))
    return ok(undefined);
  const exact = await probed(ports.registry, ecosystem, name, specifier, signal);
  if (!exact.ok) return exact;
  if (exact.value === true) return ok(undefined);
  return ok(unresolvedFact(requirement, newest(ecosystem, listing.releases)));
}

/**
 * Checks that every dependency the change's added manifest lines ask for resolves to a release its registry has, asking each package's registry once; a registry that cannot answer fails the check as its mapping says, temporary when asking again may help, and never counts as an answer either way.
 * @param ports The ports.
 * @param slot The run's checkout.
 * @param signal Stops the reads and the calls.
 * @returns The refusal that names each requirement no release satisfies, undefined when all resolve, or the failure.
 */
export async function unresolvedDependencies(
  ports: CheckPorts,
  slot: SlotFacts,
  signal: AbortSignal,
): Promise<Result<Problem | undefined, CallFailure>> {
  const requirements = await requirementsOf(ports, slot, signal);
  if (!requirements.ok) return requirements;
  const listings = new Map<string, Listing>();
  const facts: string[] = [];
  for (const requirement of requirements.value) {
    const key = `${requirement.ecosystem}:${requirement.name}`;
    const known = listings.get(key);
    const listing =
      known === undefined
        ? await listed(ports.registry, requirement.ecosystem, requirement.name, signal)
        : ok(known);
    if (!listing.ok) return listing;
    listings.set(key, listing.value);
    const fact = await judged(ports, requirement, listing.value, signal);
    if (!fact.ok) return fact;
    if (fact.value !== undefined) facts.push(fact.value);
  }
  if (facts.length === 0) return ok(undefined);
  return ok(problem(errors, 'error_dependency_unresolved', { requirements: facts.join(' ') }));
}
