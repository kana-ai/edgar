import { lstat, readFile, realpath } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { basename, extname, resolve, sep } from 'node:path';

/** The type of each file a page is made of. */
const types = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.htm', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
  ['.wasm', 'application/wasm'],
  ['.webmanifest', 'application/manifest+json'],
]);

/**
 * Reads the path a browser asks for; one badly written makes it throw, which the server answers as not found.
 * @param url What it asks for.
 * @returns The path, or undefined when it is hidden or climbs out.
 */
function pathOf(url: string): string | undefined {
  const raw = url.split(/[?#]/, 1)[0] ?? '/';
  if (/%00|%5c|%2f/i.test(raw)) return undefined;
  const path = decodeURIComponent(raw);
  return path.split('/').some((part) => part.startsWith('.')) ? undefined : path;
}

/**
 * Finds the real file behind a path, never through a link out of the folder.
 * @param top The folder's real path.
 * @param path The path in it.
 * @returns `folder`, the file's real path, or undefined when there is neither.
 */
async function placeOf(
  top: string,
  path: string,
): Promise<'folder' | { readonly file: string } | undefined> {
  const wanted = resolve(top, `.${path}`);
  if (wanted === top) return 'folder';
  if (!wanted.startsWith(`${top}${sep}`)) return undefined;
  const real = await realpath(wanted).catch(() => undefined);
  if (real === undefined || (real !== top && !real.startsWith(`${top}${sep}`))) return undefined;
  const facts = await lstat(real).catch(() => undefined);
  if (facts?.isDirectory() === true) return 'folder';
  return facts?.isFile() === true ? { file: real } : undefined;
}

/**
 * Answers that there is nothing.
 * @param response The answer.
 */
function notFound(response: ServerResponse): void {
  if (response.headersSent) response.destroy();
  else response.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
}

/**
 * Answers one request with a file, a folder's index page, a page named without its ending, or, where one page draws every address, that page.
 * @param top The folder's real path.
 * @param single Whether one page draws every address.
 * @param url What is asked for.
 * @param response The answer.
 */
async function answer(
  top: string,
  single: boolean,
  url: string,
  response: ServerResponse,
): Promise<void> {
  const path = pathOf(url);
  const direct = path === undefined ? undefined : await placeOf(top, path);
  if (direct === 'folder' && path !== undefined && !path.endsWith('/')) {
    response.writeHead(301, { location: `./${encodeURIComponent(basename(path))}/` }).end();
    return;
  }
  const other = direct === 'folder' ? `${path ?? ''}index.html` : `${path ?? ''}.html`;
  const near =
    path !== undefined && (direct === undefined || direct === 'folder')
      ? await placeOf(top, other)
      : direct;
  const drawn = single && near === undefined && path !== undefined && extname(path) === '';
  const found = drawn ? await placeOf(top, '/index.html') : near;
  const file = found === undefined || found === 'folder' ? undefined : found.file;
  const bytes = file === undefined ? undefined : await readFile(file).catch(() => undefined);
  if (file === undefined || bytes === undefined) {
    notFound(response);
    return;
  }
  const type = types.get(extname(file).toLowerCase()) ?? 'application/octet-stream';
  response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(bytes);
}

/**
 * Serves a folder's files to this machine alone, at a port the system picks.
 * @param folder The folder.
 * @param single Whether one page draws every address.
 * @returns The server and its address.
 */
export async function served(
  folder: string,
  single: boolean,
): Promise<{ readonly server: Server; readonly address: string }> {
  const top = await realpath(folder);
  const server = createServer((request, response) => {
    void answer(top, single, request.url ?? '/', response).catch(() => notFound(response));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { server, address: `http://127.0.0.1:${port}` };
}
