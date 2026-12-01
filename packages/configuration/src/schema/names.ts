import { z } from 'zod';

const slug = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** The rule a workspace, project or mount name follows, as the schema words it when a name breaks it. */
export const nameRule = 'use lowercase letters, digits and dashes, starting with a letter or digit';

/** A workspace name: a lowercase slug. */
export const WorkspaceName = z.string().regex(slug, nameRule).brand<'WorkspaceName'>();
/** A workspace name: a lowercase slug. */
export type WorkspaceName = z.infer<typeof WorkspaceName>;

/** The name people read for the workspace: 1 to 60 characters with no control characters; the slug in `name` stands in when it is unset. */
export const WorkspaceTitle = z
  .string('set workspace.title to a name in quotes, such as "Acme Robotics"')
  .trim()
  .min(1, 'give workspace.title at least one character')
  .max(60, 'keep workspace.title to 60 characters')
  .regex(/^\P{Cc}*$/u, 'use no control characters in workspace.title');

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
