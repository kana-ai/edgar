import { z } from 'zod';

const slug = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** The rule a workspace, project or mount name follows, as the schema words it when a name breaks it. */
export const nameRule = 'use lowercase letters, digits and dashes, starting with a letter or digit';

/** A workspace name: a lowercase slug. */
export const WorkspaceName = z.string().regex(slug, nameRule).brand<'WorkspaceName'>();
/** A workspace name: a lowercase slug. */
export type WorkspaceName = z.infer<typeof WorkspaceName>;

/** A project name: a lowercase slug that is also its folder name. */
export const ProjectName = z.string().regex(slug, nameRule).brand<'ProjectName'>();
/** A project name: a lowercase slug that is also its folder name. */
export type ProjectName = z.infer<typeof ProjectName>;

/** The name of an environment variable, such as EDGAR_DATABASE_URL. */
export const VariableName = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]*$/, 'use an environment variable name, such as EDGAR_DATABASE_URL');

/** A mount id in `extensions: [...]`: a lowercase slug. */
export const MountId = z.string().regex(slug, nameRule);
