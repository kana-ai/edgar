import { z } from 'zod';

/** The most characters of one line of the shell. */
export const lineLimit = 1000;

/** A line of the shell, run in the sandbox. */
const Line = z.string().trim().min(1).max(lineLimit);

/** What a project may set for its pictures; everything has a default, so a project that sets nothing gets them. */
export const Settings = z
  .strictObject({
    enabled: z.boolean().default(true),
    folder: z
      .string()
      .max(300)
      .regex(/^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*$|^\.$/, {
        error: 'use a folder of the repository, such as apps/web',
      })
      .default('.'),
    prepare: Line.optional(),
    serve: Line.optional(),
    pages: z
      .array(
        z
          .string()
          .max(300)
          .regex(/^\/(?!\/)[A-Za-z0-9._~@/-]*$/, {
            error: 'use the path of a page, such as /settings',
          }),
      )
      .max(20)
      .default([]),
  })
  .refine(
    ({ folder, prepare, serve }) => folder === '.' || prepare !== undefined || serve !== undefined,
    { error: 'name prepare or serve, which the folder is for', path: ['folder'] },
  );
/** What a project set for its pictures. */
export type Settings = z.infer<typeof Settings>;
