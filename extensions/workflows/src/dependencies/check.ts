import {
  err,
  fanOut,
  ok,
  problem,
  type CallFailure,
  type FanOutFailure,
  type Problem,
  type Result,
} from '@edgar/core';
import { errors } from '../error';
import type { CardPorts, SlotFacts } from '../shared/ports';
import { addedLines } from './diff';
import { changedRequirements, isManifest, sourceSettings, type Requirement } from './manifests';
import { listed, probed, registryTitle, type Listing } from './registries';
import { newest, satisfies, type Ecosystem } from './versions';

/** The ports the dependency check reads the change and asks the registries through. */
type CheckPorts = Pick<CardPorts, 'tree' | 'read' | 'registry'>;

/** How many packages the check asks about at once. */
const packagesAtOnce = 4;

/** How long the whole check may ask the registries before it stops as temporary. */
const checkMilliseconds = 120_000;

/**
 * Reads the lines the change added to each file: against the base, and, given a commit, only those also added since it, such as the head a fix started from.
 * @param ports The ports.
 * @param slot The run's checkout.
 * @param signal Stops the reads of the tree.
 * @param since The commit, if any.
 * @returns The added line numbers by path, or the failure to read the change.
 */
async function addedSince(
  ports: CheckPorts,
  slot: SlotFacts,
  signal: AbortSignal,
  since: string | undefined,
): Promise<Result<ReadonlyMap<string, ReadonlySet<number>>, CallFailure>> {
  const tree = await ports.tree(slot, signal);
  if (!tree.ok) return tree;
  const added = addedLines(tree.value.text);
  if (since === undefined) return ok(added);
  const later = await ports.tree({ path: slot.path, base: since }, signal);
  if (!later.ok) return later;
  const also = addedLines(later.value.text);
  const both = [...added].map(([path, lines]): [string, ReadonlySet<number>] => {
    const kept = [...lines].filter((line) => also.get(path)?.has(line) === true);
    return [path, new Set(kept)];
  });
  return ok(new Map(both));
}

/**
 * Reads one file of the checkout as text, once for the whole check.
 * @param ports The ports.
 * @param slot The run's checkout.
 * @param path The file's path.
 * @param texts The files read so far, undefined for an absent one.
 * @returns The text, undefined when the file is absent, or the failure.
 */
async function textOf(
  ports: CheckPorts,
  slot: SlotFacts,
  path: string,
  texts: Map<string, string | undefined>,
): Promise<Result<string | undefined, CallFailure>> {
  if (texts.has(path)) return ok(texts.get(path));
  const read = await ports.read(slot, path);
  if (!read.ok) return read;
  const text = read.value === null ? undefined : new TextDecoder().decode(read.value);
  texts.set(path, text);
  return ok(text);
}

/**
 * Tells whether a settings file beside a manifest or at the checkout's root sends its ecosystem's packages elsewhere than the public registry.
 * @param ports The ports.
 * @param slot The run's checkout.
 * @param path The manifest's path.
 * @param ecosystem The manifest's ecosystem.
 * @param texts The files read so far.
 * @returns True when one does, or the failure to read one.
 */
async function pointedElsewhere(
  ports: CheckPorts,
  slot: SlotFacts,
  path: string,
  ecosystem: Ecosystem,
  texts: Map<string, string | undefined>,
): Promise<Result<boolean, CallFailure>> {
  for (const setting of sourceSettings(path, ecosystem)) {
    const text = await textOf(ports, slot, setting.path, texts);
    if (!text.ok) return text;
    if (text.value !== undefined && setting.points.test(text.value)) return ok(true);
  }
  return ok(false);
}

/**
 * Reads the requirements the change's added manifest lines ask for, each package and specifier once; a manifest whose packages settings send elsewhere asks nothing.
 * @param ports The ports.
 * @param slot The run's checkout.
 * @param signal Stops the reads of the tree.
 * @param since The commit only lines also added since are read from, if any.
 * @returns The requirements, or the failure to read the change.
 */
async function requirementsOf(
  ports: CheckPorts,
  slot: SlotFacts,
  signal: AbortSignal,
  since: string | undefined,
): Promise<Result<readonly Requirement[], CallFailure>> {
  const added = await addedSince(ports, slot, signal, since);
  if (!added.ok) return added;
  const texts = new Map<string, string | undefined>();
  const found = new Map<string, Requirement>();
  for (const [path, lines] of added.value) {
    if (!isManifest(path) || lines.size === 0) continue;
    const text = await textOf(ports, slot, path, texts);
    if (!text.ok) return text;
    const requirements = changedRequirements(path, text.value ?? '', lines);
    const [first] = requirements;
    if (first === undefined) continue;
    const elsewhere = await pointedElsewhere(ports, slot, path, first.ecosystem, texts);
    if (!elsewhere.ok) return elsewhere;
    if (elsewhere.value) continue;
    for (const requirement of requirements) found.set(JSON.stringify(requirement), requirement);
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
 * Judges one requirement against its registry's listing: a package the registry does not know is not judged, since it may come from a private registry; one with a release that satisfies it holds, a Python pre-release too when no final release does, as pip and uv fall back to one; a version no listing shows is asked about on its own.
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
  const held = (prereleases: boolean) =>
    listing.releases.some((release) => satisfies(ecosystem, release, specifier, prereleases));
  if (held(false) || (ecosystem === 'python' && held(true))) return ok(undefined);
  const exact = await probed(ports.registry, ecosystem, name, specifier, signal);
  if (!exact.ok) return exact;
  if (exact.value === true) return ok(undefined);
  return ok(unresolvedFact(requirement, newest(ecosystem, listing.releases)));
}

/**
 * Asks one package's registry once and judges every requirement of that package.
 * @param ports The ports.
 * @param group The requirements of one package, the same ecosystem and name.
 * @param signal Stops the calls.
 * @returns Why each that does not resolve does not, or the failure.
 */
async function packageFacts(
  ports: CheckPorts,
  group: readonly Requirement[],
  signal: AbortSignal,
): Promise<Result<readonly string[], CallFailure>> {
  const [first] = group;
  if (first === undefined) return ok([]);
  const listing = await listed(ports.registry, first.ecosystem, first.name, signal);
  if (!listing.ok) return listing;
  const facts: string[] = [];
  for (const requirement of group) {
    const fact = await judged(ports, requirement, listing.value, signal);
    if (!fact.ok) return fact;
    if (fact.value !== undefined) facts.push(fact.value);
  }
  return ok(facts);
}

/**
 * Names why the asking stopped: the first failure, or a temporary stop when the check ran out of time or the step was stopped.
 * @param failure Why the fan-out stopped.
 * @returns The failure.
 */
function stoppedBy(failure: FanOutFailure<CallFailure>): CallFailure {
  if (failure.code === 'failed') return failure.first;
  const reason =
    failure.code === 'timed_out'
      ? `it ran past ${checkMilliseconds / 1000} seconds`
      : 'the step was stopped';
  const found = problem(errors, 'error_dependency_check_stopped', { reason });
  return { ...found, retry: 'temporary', progress: 'sent_without_answer' };
}

/**
 * Checks that every dependency the change's added manifest lines ask for resolves to a release its registry has, asking each package's registry once, at most four at once and within one time limit, the first failure stopping the rest; a registry that cannot answer fails the check as its mapping says, temporary when asking again may help, and never counts as an answer either way.
 * @param ports The ports.
 * @param slot The run's checkout.
 * @param signal Stops the reads and the calls.
 * @param since The commit only lines also added since are judged from, such as the head a fix started from; none judges every line the change added.
 * @returns The refusal that names each requirement no release satisfies, undefined when all resolve, or the failure.
 */
export async function unresolvedDependencies(
  ports: CheckPorts,
  slot: SlotFacts,
  signal: AbortSignal,
  since?: string,
): Promise<Result<Problem | undefined, CallFailure>> {
  const requirements = await requirementsOf(ports, slot, signal, since);
  if (!requirements.ok) return requirements;
  const packages = Map.groupBy(
    requirements.value,
    (requirement) => `${requirement.ecosystem}:${requirement.name}`,
  );
  const bounds = { limit: packagesAtOnce, signal, timeoutMilliseconds: checkMilliseconds };
  const found = await fanOut([...packages.values()], bounds, (group, _index, joined) =>
    packageFacts(ports, group, joined),
  );
  if (!found.ok) return err(stoppedBy(found.error));
  const facts = found.value.flat();
  if (facts.length === 0) return ok(undefined);
  return ok(problem(errors, 'error_dependency_unresolved', { requirements: facts.join(' ') }));
}
