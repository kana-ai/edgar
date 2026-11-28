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

/**
 * Parses the front matter of a SKILL.md and leaves its text unread.
 * @param file The file's path under the workspace.
 * @param folder The skill's folder name, which must equal its name.
 * @param text The file's text.
 * @returns The front matter, or every problem found.
 */
export function parseSkill(
  file: string,
  folder: string,
  text: string,
): Result<SkillFrontmatter, Problems> {
  const document = splitDocument(file, text);
  if (!document.ok) return document;
  const frontmatter = parseFrontmatter(file, SkillFrontmatter, document.value.data);
  if (!frontmatter.ok) return frontmatter;
  if (frontmatter.value.name !== folder) {
    return err([
      problem(errors, 'error_name_mismatch', { file, name: folder, found: frontmatter.value.name }),
    ]);
  }
  return ok(frontmatter.value);
}
