import { err, ok, problem, type Problems, type Result } from '@edgar/core';
import { z } from 'zod';
import { parseFrontmatter, splitDocument } from '../definitions/document';
import { skillName } from '../definitions/names';
import { errors } from '../error';

/** The front matter of a SKILL.md: the only part read before the skill is used. */
export const SkillFrontmatter = z.strictObject({
  name: skillName,
  description: z.string().min(1).max(300),
});
/** The front matter of a SKILL.md. */
export type SkillFrontmatter = z.infer<typeof SkillFrontmatter>;

/** A skill's front matter with the headings of its sections. */
export type ParsedSkill = SkillFrontmatter & { readonly headings: readonly string[] };

/** A second or third level Markdown heading, as the line holds it. */
const headingLine = /^#{2,3}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;

/**
 * Lists the section headings of a skill's text, second and third level, in order, skipping any inside a code fence.
 * @param body The skill's text after its front matter.
 * @returns The headings without their marks.
 */
function headingsOf(body: string): readonly string[] {
  let fenced = false;
  const found: string[] = [];
  for (const line of body.split('\n')) {
    if (line.trimStart().startsWith('```')) fenced = !fenced;
    else if (!fenced) {
      const heading = headingLine.exec(line)?.[1];
      if (heading !== undefined) found.push(heading);
    }
  }
  return found;
}

/**
 * Parses the front matter of a SKILL.md and the headings of its sections, and leaves the rest of its text unread.
 * @param file The file's path under the workspace.
 * @param folder The skill's folder name, which must equal its name.
 * @param text The file's text.
 * @returns The front matter and headings, or every problem found.
 */
export function parseSkill(
  file: string,
  folder: string,
  text: string,
): Result<ParsedSkill, Problems> {
  const document = splitDocument(file, text);
  if (!document.ok) return document;
  const frontmatter = parseFrontmatter(file, SkillFrontmatter, document.value.data);
  if (!frontmatter.ok) return frontmatter;
  if (frontmatter.value.name !== folder) {
    return err([
      problem(errors, 'error_name_mismatch', { file, name: folder, found: frontmatter.value.name }),
    ]);
  }
  return ok({ ...frontmatter.value, headings: headingsOf(document.value.body) });
}
