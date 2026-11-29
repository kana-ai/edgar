import { err, ok, problem, type Problems, type Result } from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';
import { parseFrontmatter, splitDocument } from './document';
import {
  agentName,
  effortLevels,
  modelAlias,
  reservedPrefix,
  reservedPrefixes,
  runtimeNames,
  skillName,
  ToolName,
} from './names';

const memoryAccess = z.enum(['none', 'recall', 'recall+capture']);

/** The front matter of an AGENT.md: plain YAML, every key known, tools and skills empty unless named, no effort unless set, which keeps the runtime's own default, and no fallback model unless set. */
export const AgentFrontmatter = z.strictObject({
  name: agentName,
  description: z.string().min(1).max(300),
  runtime: z.enum(runtimeNames),
  model: modelAlias,
  fallback_model: modelAlias.optional(),
  effort: z.enum(effortLevels).optional(),
  tools: z.array(ToolName).max(32).default([]),
  skills: z.array(skillName).max(32).default([]),
  memory: z.strictObject({
    project: memoryAccess.default('recall'),
    agent: memoryAccess.default('none'),
  }),
});
/** The front matter of an AGENT.md. */
export type AgentFrontmatter = z.infer<typeof AgentFrontmatter>;

/** A permanent agent read from `agents/<name>/AGENT.md`; sessions pin its hash. */
export interface AgentDefinition {
  readonly file: string;
  readonly frontmatter: AgentFrontmatter;
  readonly instructions: string;
  readonly definitionSha256: string;
}

/** The largest instruction text an AGENT.md may hold, in bytes. */
export const instructionsLimit = 32_768;

/**
 * Checks what the schema cannot: the name matches the folder, is not reserved, and the text fits.
 * @param file The file's path, for messages.
 * @param folder The agent's folder name.
 * @param frontmatter The parsed front matter.
 * @param body The instruction text.
 * @returns Every problem found.
 */
function rulesOf(
  file: string,
  folder: string,
  frontmatter: AgentFrontmatter,
  body: string,
): Problems {
  const name = frontmatter.name;
  const prefix = reservedPrefix(name);
  const bytes = Buffer.byteLength(body);
  return [
    ...(name === folder
      ? []
      : [problem(errors, 'error_name_mismatch', { file, name: folder, found: name })]),
    ...(prefix === undefined
      ? []
      : [
          problem(errors, 'error_name_reserved', {
            name,
            prefix,
            reserved: reservedPrefixes.join(' or '),
          }),
        ]),
    ...(bytes <= instructionsLimit
      ? []
      : [
          problem(errors, 'error_instructions_too_large', {
            file,
            bytes,
            limit: instructionsLimit,
          }),
        ]),
  ];
}

/**
 * Parses an AGENT.md: strict YAML front matter, then the instruction text kept as it is.
 * @param file The file's path under the workspace.
 * @param folder The agent's folder name, which must equal its name.
 * @param text The file's text.
 * @returns The definition with the sha256 of the whole file, or every problem found.
 */
export function parseAgent(
  file: string,
  folder: string,
  text: string,
): Result<AgentDefinition, Problems> {
  const document = splitDocument(file, text);
  if (!document.ok) return document;
  const frontmatter = parseFrontmatter(file, AgentFrontmatter, document.value.data);
  if (!frontmatter.ok) return frontmatter;
  const problems = rulesOf(file, folder, frontmatter.value, document.value.body);
  if (problems.length > 0) return err(problems);
  return ok({
    file,
    frontmatter: frontmatter.value,
    instructions: document.value.body,
    definitionSha256: new Bun.CryptoHasher('sha256').update(text).digest('hex'),
  });
}
