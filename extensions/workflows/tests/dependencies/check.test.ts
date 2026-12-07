import { err, ok, type Fetcher } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { unresolvedDependencies } from '../../src/dependencies/check';
import type { TreeFacts } from '../../src/shared/ports';
import { recorded } from '../fixtures/registries';
import { unexpected } from '../shared/world';

/** A signal no test fires. */
const signal = new AbortController().signal;

/** The run's checkout. */
const slot = { path: '/slots/run', base: 'a'.repeat(40) };

/**
 * Builds the diff of a requirements file whose second line the change turns from one line into another.
 * @param before The line before.
 * @param after The line after.
 * @returns The diff.
 */
function requirementsDiff(before: string, after: string): string {
  return [
    'diff --git a/requirements.txt b/requirements.txt',
    '--- a/requirements.txt',
    '+++ b/requirements.txt',
    '@@ -1,2 +1,2 @@',
    ' numpy==2.1.0',
    `-${before}`,
    `+${after}`,
  ].join('\n');
}

/**
 * Builds the tree facts of a diff.
 * @param text The diff.
 * @returns The facts.
 */
function treeOf(text: string): TreeFacts {
  const fingerprint = { kind: 'computed', value: 'tree' } as const;
  return { recorded: [], changed: [], diffLines: 2, fingerprint, text, hunks: [] };
}

/**
 * Builds the check's ports over one requirements file and a registry that answers each address with its status and body.
 * @param line The requirement the change writes on the file's second line.
 * @param answers The registry's answers by address.
 * @returns The ports and the addresses asked.
 */
function portsFor(line: string, answers: ReadonlyMap<string, () => Promise<Response>>) {
  const asked: string[] = [];
  const registry: Fetcher = async (url) => {
    asked.push(url);
    const answer = answers.get(url);
    if (answer === undefined) throw new Error(`no answer for ${url}`);
    return answer();
  };
  const ports = {
    tree: async () => ok(treeOf(requirementsDiff('av==19.0.2', line))),
    read: async () => ok(new TextEncoder().encode(`numpy==2.1.0\n${line}\n`)),
    registry,
  };
  return { ports, asked };
}

/** The address PyPI lists av's releases at. */
const avAddress = 'https://pypi.org/pypi/av/json';

/**
 * Answers with av's releases as PyPI listed them when 19.0.2 was the newest.
 * @returns The answers by address.
 */
function avListed(): ReadonlyMap<string, () => Promise<Response>> {
  return new Map([[avAddress, async () => new Response(await recorded('pypi.json'))]]);
}

describe('unresolvedDependencies', () => {
  test('refuses av>19.0.2, since no release of av is newer, naming the package, the specifier and the newest release', async () => {
    const { ports } = portsFor('av>19.0.2', avListed());
    const found = await unresolvedDependencies(ports, slot, signal);
    if (!found.ok || found.value === undefined) throw new Error('av>19.0.2 was not refused');
    expect(found.value.code).toBe('error_dependency_unresolved');
    expect(found.value.message).toContain('av >19.0.2');
    expect(found.value.message).toContain('PyPI');
    expect(found.value.message).toContain('19.0.2.');
  });

  test('takes a version that exists, and a range a release satisfies', async () => {
    for (const line of ['av==19.0.2', 'av>=19.0', 'av~=18.1']) {
      const { ports, asked } = portsFor(line, avListed());
      expect(await unresolvedDependencies(ports, slot, signal)).toEqual({
        ok: true,
        value: undefined,
      });
      expect(asked).toEqual([avAddress]);
    }
  });

  test('refuses a withdrawn release a range would pick, and a version that never existed', async () => {
    for (const line of ['av>19.0.0,<19.0.2', 'av==19.0.9']) {
      const { ports } = portsFor(line, avListed());
      const found = await unresolvedDependencies(ports, slot, signal);
      expect(found.ok && found.value?.code).toBe('error_dependency_unresolved');
    }
  });

  test('does not judge a package its registry does not know, which may come from a private one', async () => {
    const answers = new Map([[avAddress, async () => new Response('', { status: 404 })]]);
    const { ports } = portsFor('av>19.0.2', answers);
    expect(await unresolvedDependencies(ports, slot, signal)).toEqual({
      ok: true,
      value: undefined,
    });
  });

  test('fails as temporary while the registry cannot answer, never judging the change either way', async () => {
    const answers = new Map([[avAddress, async () => new Response('', { status: 503 })]]);
    const { ports } = portsFor('av>19.0.2', answers);
    const found = await unresolvedDependencies(ports, slot, signal);
    if (found.ok) throw new Error('an outage was taken as an answer');
    expect(found.error).toMatchObject({ code: 'error_registry_unavailable', retry: 'temporary' });
  });

  test('asks nothing when no manifest changed, and passes on a failure to read the change', async () => {
    const { ports, asked } = portsFor('av>19.0.2', new Map());
    const quiet = {
      ...ports,
      tree: async () => ok(treeOf('diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n+x')),
    };
    expect(await unresolvedDependencies(quiet, slot, signal)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(asked).toEqual([]);
    const broken = { ...ports, tree: async () => err(unexpected) };
    expect(await unresolvedDependencies(broken, slot, signal)).toEqual(err(unexpected));
  });
});
