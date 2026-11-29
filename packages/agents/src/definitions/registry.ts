import { err, ok, problem, type Problems, type Result, type SkillName } from '@edgar/core';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { errors } from '../error';
import { loadSkills, type SkillCatalog } from '../skills/catalog';
import { readDefinitions } from '../skills/loader';
import { parseAgent, type AgentDefinition } from './agent';

/** The permanent agents and the shared skills a workspace exposes. */
export interface Registry {
  readonly agents: readonly AgentDefinition[];
  readonly skills: SkillCatalog;
}

/**
 * Counts the single-character edits between two words.
 * @param left One word.
 * @param right The other word.
 * @returns The edit distance.
 */
function distance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_value, index) => index);
  for (let row = 0; row < left.length; row += 1) {
    const current = [row + 1];
    for (let column = 0; column < right.length; column += 1) {
      const replace = (previous[column] ?? 0) + (left[row] === right[column] ? 0 : 1);
      current.push(Math.min((previous[column + 1] ?? 0) + 1, (current[column] ?? 0) + 1, replace));
    }
    previous = current;
  }
  return previous[right.length] ?? 0;
}

/**
 * Finds the known name closest to an unknown one.
 * @param name The unknown name.
 * @param known The names that exist.
 * @returns The closest name in quotes, or a note that none exist.
 */
function closest(name: string, known: readonly string[]): string {
  const [best] = known.toSorted((left, right) => distance(name, left) - distance(name, right));
  return best === undefined ? 'none, the catalog is empty' : `"${best}"`;
}

/**
 * Checks that every skill an agent names is in the catalog.
 * @param agent The agent.
 * @param skills The catalog.
 * @returns One problem per unknown skill.
 */
function unknownSkills(
  agent: { readonly file: string; readonly frontmatter: { readonly skills: readonly string[] } },
  skills: SkillCatalog,
): Problems {
  const known: readonly string[] = skills.map((skill) => skill.name);
  return agent.frontmatter.skills
    .filter((skill) => !known.includes(skill))
    .map((skill) =>
      problem(errors, 'error_skill_unknown', {
        file: agent.file,
        skill,
        closest: closest(skill, known),
      }),
    );
}

/**
 * Finds the folder whose `skills/` holds Edgar's own skills, which every workspace gets: the repository when Edgar runs from source, the release folder above `bin/` when it runs as a compiled binary.
 * @param moduleUrl This module's URL, under /$bunfs/ inside a compiled binary.
 * @param executable The running executable's path.
 * @returns The folder.
 */
export function edgarRootOf(moduleUrl: string, executable: string): string {
  return moduleUrl.startsWith('file:///$bunfs/')
    ? dirname(dirname(executable))
    : fileURLToPath(new URL('../../../../', moduleUrl));
}

const edgarRoot = edgarRootOf(import.meta.url, process.execPath);

/** The most skills one agent may load, its own and the forced ones together. */
const skillsLimit = 32;

/** Where Edgar's built-in skills live (tests point it elsewhere), and the skills every agent of the workspace loads first. */
export interface RegistryOptions {
  readonly builtIn?: string;
  readonly forced?: readonly SkillName[];
}

/**
 * Tells whether a skill name is one Edgar reserves for its built-in skills.
 * @param name The skill's name.
 * @returns True for edgar and edgar-*.
 */
function reserved(name: string): boolean {
  return name === 'edgar' || name.startsWith('edgar-');
}

/**
 * Loads the catalog: the workspace's skills, which may not take a reserved name, beneath which Edgar's built-in skills sit.
 * @param root The workspace root.
 * @param builtIn The folder holding Edgar's skills.
 * @returns The catalog sorted by name, or every problem found.
 */
async function catalogOf(root: string, builtIn: string): Promise<Result<SkillCatalog, Problems>> {
  const [own, edgar] = await Promise.all([
    loadSkills(root),
    builtIn === root ? Promise.resolve(ok([])) : loadSkills(builtIn),
  ]);
  if (!own.ok || !edgar.ok)
    return err([...(own.ok ? [] : own.error), ...(edgar.ok ? [] : edgar.error)]);
  const taken = own.value.filter((skill) => builtIn !== root && reserved(skill.name));
  if (taken.length > 0)
    return err(
      taken.map((skill) =>
        problem(errors, 'error_skill_reserved', {
          file: `skills/${skill.name}/SKILL.md`,
          skill: skill.name,
        }),
      ),
    );
  return ok(
    [...own.value, ...edgar.value].toSorted((left, right) => left.name.localeCompare(right.name)),
  );
}

/**
 * Puts the forced skills first in an agent's skills, once each.
 * @param agent The agent.
 * @param forced The skills every agent loads.
 * @returns The agent with its merged skills, or the problem when they pass the limit.
 */
function withForced(
  agent: AgentDefinition,
  forced: readonly SkillName[],
): Result<AgentDefinition, Problems> {
  const skills = [...new Set([...forced, ...agent.frontmatter.skills])];
  if (skills.length > skillsLimit)
    return err([
      problem(errors, 'error_agent_skills_exceeded', {
        file: agent.file,
        count: String(skills.length),
        limit: String(skillsLimit),
      }),
    ]);
  return ok({ ...agent, frontmatter: { ...agent.frontmatter, skills } });
}

/**
 * Loads a workspace's permanent agents from `agents/<name>/AGENT.md` and its skills from `skills/<name>/SKILL.md` with Edgar's built-in skills, giving every agent the workspace's forced skills first.
 * shortcut: an agent's definition hash covers its file only, so changing the forced skills does not mark agents changed; add the forced list to the hash if a resync must follow it.
 * @param root The workspace root.
 * @param options Where Edgar's skills live, and the forced skills from edgar.toml.
 * @returns The registry, agents sorted by name, or every problem found across the files.
 */
export async function loadRegistry(
  root: string,
  options: RegistryOptions = {},
): Promise<Result<Registry, Problems>> {
  const skills = await catalogOf(root, options.builtIn ?? edgarRoot);
  const entries = await readDefinitions(root, 'agents', 'AGENT.md');
  const parsed = entries.ok
    ? entries.value.map((entry) => parseAgent(entry.file, entry.folder, entry.text))
    : [];
  const merged = parsed.flatMap((result) =>
    result.ok ? [withForced(result.value, options.forced ?? [])] : [],
  );
  const agents = merged.flatMap((result) => (result.ok ? [result.value] : []));
  const forcedFile = { file: 'edgar.toml', frontmatter: { skills: options.forced ?? [] } };
  const problems = [
    ...(skills.ok
      ? [forcedFile, ...agents].flatMap((agent) => unknownSkills(agent, skills.value))
      : skills.error),
    ...(entries.ok ? [] : entries.error),
    ...parsed.flatMap((result) => (result.ok ? [] : result.error)),
    ...merged.flatMap((result) => (result.ok ? [] : result.error)),
  ];
  if (problems.length > 0 || !skills.ok) return err(problems);
  return ok({ agents, skills: skills.value });
}

/** A project of the workspace by name, with its folder, `projects/<name>`. */
export interface ProjectFolder {
  readonly name: string;
  readonly folder: string;
}

/**
 * Checks one project's skills against the shared catalog: none may take a reserved name or a name the workspace or Edgar already holds.
 * @param project The project.
 * @param own The project's skills.
 * @param shared The shared catalog.
 * @returns Every problem found.
 */
function projectProblems(
  project: ProjectFolder,
  own: SkillCatalog,
  shared: SkillCatalog,
): Problems {
  const held = new Set(shared.map((skill) => skill.name));
  return own.flatMap((skill) => {
    const file = `projects/${project.name}/skills/${skill.name}/SKILL.md`;
    if (reserved(skill.name))
      return [problem(errors, 'error_skill_reserved', { file, skill: skill.name })];
    if (held.has(skill.name))
      return [problem(errors, 'error_skill_project_shadowed', { file, skill: skill.name })];
    return [];
  });
}

/**
 * Loads each project's own skills from `projects/<name>/skills/<skill>/SKILL.md`, which every agent reads in that project's runs and no other project's.
 * @param projects The workspace's projects.
 * @param shared The shared catalog, whose names a project skill may not take.
 * @returns The skills by project name, sorted, or every problem found across the projects.
 */
export async function loadProjectSkills(
  projects: readonly ProjectFolder[],
  shared: SkillCatalog,
): Promise<Result<ReadonlyMap<string, SkillCatalog>, Problems>> {
  const loaded = await Promise.all(projects.map((project) => loadSkills(project.folder)));
  const problems = loaded.flatMap((result, index) => {
    const project = projects[index];
    if (project === undefined) return [];
    return result.ok ? projectProblems(project, result.value, shared) : result.error;
  });
  if (problems.length > 0) return err(problems);
  const byProject = new Map<string, SkillCatalog>();
  projects.forEach((project, index) => {
    const result = loaded[index];
    if (result?.ok === true && result.value.length > 0) byProject.set(project.name, result.value);
  });
  return ok(byProject);
}
