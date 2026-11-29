import { EvidenceImageName, ok, type Problem, type Result } from '@edgar/core';
import { transaction, type Database } from '@edgar/database';
import { imageKindNames, imageKindOf, imageKinds } from '../cards/evidence';
import { readRunBytes, type RunFiles } from '../handlers/folder';
import { refusedAnswer, respond } from './answer';
import type { Limiter } from './rate';

/** Where the file of a public image is kept: its run and its path in the run's folder. */
export interface PublicFile {
  readonly run: string;
  readonly path: string;
}

/** Finds the file of one public name, or undefined when no kept image has it. */
export type FindImage = (name: string) => Promise<Result<PublicFile | undefined, Problem>>;

/** The most bytes an image served may hold, as many as an evidence file may. */
const imageLimit = 5 * 1024 * 1024;

/** What every image answer carries: no sniffing, kept for a year as it never changes, no script or frame, shown on any site, and no referrer. */
const imageHeaders = {
  'x-content-type-options': 'nosniff',
  'cache-control': 'public, max-age=31536000, immutable',
  'content-security-policy': "default-src 'none'; sandbox",
  'cross-origin-resource-policy': 'cross-origin',
  'referrer-policy': 'no-referrer',
};

/**
 * Answers a name that is not served, the same for every reason, so nothing tells a kept file from a missing one.
 * @returns The 404.
 */
function missing(): Response {
  return Response.json(
    { code: 'error_route_not_found' },
    { status: 404, headers: { 'x-content-type-options': 'nosniff' } },
  );
}

/**
 * Builds the finder that reads a public name from the run artifacts.
 * @param database The server's database.
 * @returns The finder.
 */
export function findOf(database: Database): FindImage {
  return (name) =>
    transaction(database, async (open) => {
      const row = await open
        .selectFrom('artifacts')
        .select(['run_id', 'path'])
        .where('public_name', '=', name)
        .executeTakeFirst();
      return ok(row === undefined ? undefined : { run: row.run_id, path: row.path });
    });
}

/**
 * Builds `GET /pub/<name>`, which shows a kept evidence image to anyone, with no sign-in, so a forge can show it in a pull request: only a name a kept image has, only when its bytes are the kind its name says, and a 404 for anything else.
 * shortcut: behind a proxy every request has the proxy's address, so the limit counts all requests together; key it by an address the proxy forwards if one limit for everyone is too few.
 * @param options Where the run files are, how a name is found, and the limiter per client address.
 * @returns The endpoint.
 */
export function publicImages(options: {
  readonly files: RunFiles;
  readonly find: FindImage;
  readonly limiter: Limiter;
}): (request: Request, address: string) => Promise<Response> {
  return async (request, address) => {
    const taken = options.limiter.take(address);
    if (!taken.ok)
      return respond(
        refusedAnswer(
          'rate_limited',
          `Too many requests; try again in ${taken.retryAfterSeconds} s.`,
        ),
      );
    const path = new URL(request.url).pathname;
    const name = EvidenceImageName.safeParse(path.startsWith('/pub/') ? path.slice(5) : '');
    const kind = imageKindNames.find((entry) => name.data?.endsWith(`.${entry}`) === true);
    if (!name.success || kind === undefined) return missing();
    const found = await options.find(name.data);
    if (!found.ok || found.value === undefined) return missing();
    const read = await readRunBytes(options.files, found.value.run, found.value.path, imageLimit);
    if (!read.ok || read.value === undefined || imageKindOf(read.value) !== kind) return missing();
    return new Response(read.value, {
      headers: { 'content-type': imageKinds[kind].mediaType, ...imageHeaders },
    });
  };
}
