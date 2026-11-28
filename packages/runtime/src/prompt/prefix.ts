import type { Brand } from '@edgar/core';
import { z } from 'zod';

/** The byte-stable start of every request of a session; equal input gives equal bytes. */
export type PromptPrefix = Brand<
  { readonly bytes: Uint8Array; readonly sha256: string },
  'PromptPrefix'
>;

/** One skill as the prefix lists it. */
export interface PrefixSkill {
  readonly name: string;
  readonly description: string;
  /**
   * The folder holding the skill's SKILL.md where the session can read it.
   * shortcut: a session with no slot has no readable home to copy a skill into, so it gets no path and sees only the name and description; give such sessions a readable copy when one of them needs a skill's text.
   */
  readonly path?: string;
}

/** What goes into a prefix: never the time, a run id or a member. */
export interface PrefixInput {
  readonly instructions: string;
  readonly skills: readonly PrefixSkill[];
  readonly tools: readonly string[];
  readonly facts: Readonly<Record<string, string>>;
}

/** The line that opens the skills when the session can read them. */
const readSkills =
  "Read every listed skill's SKILL.md before you start, and follow it where your instructions name it.";

const prefixSchema = z.custom<PromptPrefix>(
  (value) =>
    z
      .object({ bytes: z.instanceof(Uint8Array), sha256: z.string().regex(/^[0-9a-f]{64}$/) })
      .safeParse(value).success,
);

/**
 * Builds the prefix: instructions, then the skills, tools and workspace facts, each sorted, so the order of the input never changes the bytes; a skill with a path names its SKILL.md, and the skills then open with the order to read them.
 * @param input The agent's instructions, skill handles, tool menu and workspace facts.
 * @returns The prefix bytes and their sha256.
 */
export function buildPrefix(input: PrefixInput): PromptPrefix {
  const skills = input.skills
    .map((skill) =>
      skill.path === undefined
        ? `- ${skill.name}: ${skill.description}`
        : `- ${skill.name}: ${skill.description} (read ${skill.path}/SKILL.md)`,
    )
    .toSorted();
  const readable = input.skills.some((skill) => skill.path !== undefined);
  const tools = input.tools.map((tool) => `- ${tool}`).toSorted();
  const facts = Object.entries(input.facts)
    .map(([name, value]) => `- ${name}: ${value}`)
    .toSorted();
  const text = [
    input.instructions.trimEnd(),
    '',
    '# Skills',
    ...(readable ? [readSkills] : []),
    ...skills,
    '',
    '# Tools',
    ...tools,
    '',
    '# Workspace',
    ...facts,
    '',
  ].join('\n');
  const bytes = new TextEncoder().encode(text);
  return prefixSchema.parse({
    bytes,
    sha256: new Bun.CryptoHasher('sha256').update(bytes).digest('hex'),
  });
}
