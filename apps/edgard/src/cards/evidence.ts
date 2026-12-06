import type { CardPorts } from '@edgar/extension-workflows';
import {
  describeThrown,
  err,
  fromPromise,
  inside,
  ok,
  problem,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import { transaction, type Database } from '@edgar/database';
import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errors } from '../error';

/** The folder in a run's folder that holds one folder of evidence files per provider's mount. */
export const evidenceFolder = 'evidence';

/**
 * Tells the place in a run's folder of one provider's files.
 * @param mount The provider's mount.
 * @param take The head they were taken again at, undefined for the first time.
 * @returns The place.
 */
export function evidencePlace(mount: string, take: string | undefined): string {
  return take === undefined ? `${evidenceFolder}/${mount}` : `${evidenceFolder}/${mount}/${take}`;
}

/** The image kinds a forge may show, by the extension of their public name: the media type they are served as, and the bytes each such file holds at an offset. */
export const imageKinds = {
  png: { mediaType: 'image/png', marks: [[0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]]] },
  jpg: { mediaType: 'image/jpeg', marks: [[0, [0xff, 0xd8, 0xff]]] },
  webp: {
    mediaType: 'image/webp',
    marks: [
      [0, [0x52, 0x49, 0x46, 0x46]],
      [8, [0x57, 0x45, 0x42, 0x50]],
    ],
  },
} as const;

/** An image kind, as the extension of a public name. */
export type ImageKind = keyof typeof imageKinds;

/** Every image kind. */
export const imageKindNames = ['png', 'jpg', 'webp'] as const satisfies readonly ImageKind[];

/**
 * Tells an image's kind by the bytes it starts with, never by its name.
 * @param bytes The file's bytes.
 * @returns The kind, or undefined when the bytes are no png, jpeg or webp.
 */
export function imageKindOf(bytes: Uint8Array): ImageKind | undefined {
  return imageKindNames.find((kind) =>
    imageKinds[kind].marks.every(([offset, mark]) =>
      mark.every((byte, index) => bytes[offset + index] === byte),
    ),
  );
}

/** One image of a provider that gets a public name: its file name, the public name, its sha256 and its size. */
export interface PublicImage {
  readonly file: string;
  readonly name: string;
  readonly sha256: Buffer;
  readonly bytes: number;
}

/** Records the public names of the images in one folder of a run's folder, dropping every name an earlier try gave there. */
export type RecordImages = (
  run: RunId,
  folder: string,
  images: readonly PublicImage[],
) => Promise<Result<undefined, Problem>>;

/**
 * Builds the recorder that keeps public names on the run's artifacts, in one transaction.
 * @param database The worker's database.
 * @returns The recorder.
 */
export function recordOf(database: Database): RecordImages {
  return (run, folder, images) =>
    transaction(database, async (open) => {
      await open
        .updateTable('artifacts')
        .set({ public_name: null })
        .where('run_id', '=', run)
        .where((where) => where.fn<boolean>('starts_with', ['path', where.val(`${folder}/`)]))
        .execute();
      if (images.length > 0)
        await open
          .insertInto('artifacts')
          .values(
            images.map((image) => ({
              run_id: run,
              kind: 'file',
              path: `${folder}/${image.file}`,
              sha256: image.sha256,
              bytes: image.bytes,
              public_name: image.name,
            })),
          )
          .onConflict((conflict) =>
            conflict.columns(['run_id', 'path']).doUpdateSet((update) => ({
              sha256: update.ref('excluded.sha256'),
              bytes: update.ref('excluded.bytes'),
              public_name: update.ref('excluded.public_name'),
            })),
          )
          .execute();
      return ok(undefined);
    });
}

/**
 * Gives each png, jpeg or webp file a public name of 32 random hex characters and its kind's extension; any other file gets none.
 * @param files A provider's files.
 * @returns The images.
 */
function imagesOf(files: Parameters<CardPorts['keep']>[2]): PublicImage[] {
  return files.flatMap((entry) => {
    const kind = imageKindOf(entry.contents);
    if (kind === undefined) return [];
    const sha256 = Buffer.from(new Bun.CryptoHasher('sha256').update(entry.contents).digest());
    const name = `${randomBytes(16).toString('hex')}.${kind}`;
    return [{ file: entry.name, name, sha256, bytes: entry.contents.byteLength }];
  });
}

/**
 * Builds the port that keeps a provider's evidence files in the run's folder, under `evidence/<mount>/`, or `evidence/<mount>/<head>/` when they are taken again, and gives each image among them a public name; each call replaces what an earlier try wrote there, and a name that would leave that folder is refused.
 * @param runsRoot The runs folder.
 * @param record Records the public names.
 * @returns The port.
 */
export function keepOf(runsRoot: string, record: RecordImages): CardPorts['keep'] {
  return async (context, mount, files, take) => {
    const place = evidencePlace(mount, take);
    const folder = join(runsRoot, context.runId, place);
    const unwritable = (reason: string) =>
      err(problem(errors, 'error_evidence_unwritable', { mount, run: context.runId, reason }));
    const outside = files.find((entry) => !inside(folder, entry.name));
    if (!inside(join(runsRoot, context.runId), place) || outside !== undefined)
      return unwritable('a file name leaves its folder');
    const written = await fromPromise(async () => {
      await rm(folder, { recursive: true, force: true });
      await mkdir(folder, { recursive: true });
      for (const entry of files)
        await writeFile(join(folder, entry.name), entry.contents, { mode: 0o640 });
    }, describeThrown);
    if (!written.ok) return unwritable(written.error);
    const images = imagesOf(files);
    const recorded = await record(context.runId, place, images);
    if (!recorded.ok) return recorded;
    return ok(Object.fromEntries(images.map((image) => [image.file, image.name])));
  };
}
