import type { Withheld } from './shapes.ts';
import { freeze, read, rest } from './scripts.ts';
import type { Glance } from './walk.ts';
import { inner, type Answer, type Fields, type Page } from './wire.ts';

/** The window every page is looked at in. */
export const viewport = { width: 1280, height: 800 };

/** The tallest picture, the most bytes of one, and the most bytes of a page's text. */
const limits = { height: 4000, picture: 3 * 1024 * 1024, text: 80_000 };

/** The most lost files named, and links followed, of one page. */
const named = { lost: 5, links: 200 };

/** The kinds of file a page is drawn with. */
const drawing = new Set(['Stylesheet', 'Script', 'Image', 'Font']);

/** What a page asks for and draws nothing with: a stream that stays open, and a beacon. */
const endless = new Set(['EventSource', 'Ping']);

/** A template's marks no server filled. */
const unfilled = /\{\{[^{}]*\}\}|\{%[^%]*%\}|<%[^%]*%>/;

/** How long a page may stay quiet to be ready, settle at most, and take altogether, in milliseconds. */
export interface Waits {
  readonly quiet: number;
  readonly settle: number;
  readonly page: number;
}

/** One page as it was drawn, or why the browser could not. */
type Drawn =
  | { readonly ok: true; readonly glance: Glance }
  | { readonly ok: false; readonly reason: string };

/** What a page did while it was open. */
interface Heard {
  readonly lost: Set<string>;
  readonly going: Set<unknown>;
  readonly documents: Map<unknown, number>;
  errors: number;
  since: number;
  loaded: boolean;
}

/**
 * Waits.
 * @param milliseconds How long.
 * @returns When it is over.
 */
function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/**
 * Names a lost file: its path on this site, or the other site and its path there; never its query.
 * @param address The site's address.
 * @param url The file's address.
 * @returns The name.
 */
function nameOf(address: string, url: string): string {
  if (!URL.canParse(url)) return 'a file';
  const { origin, host, pathname } = new URL(url);
  return (origin === address ? pathname : `${host}${pathname}`).slice(0, 100);
}

/**
 * Hears what the page does: the files it asks for and does not get, the errors of its scripts, its dialogs, and when it is quiet.
 * @param page The page.
 * @param address The site's address.
 * @returns What it heard, kept up to date.
 */
function hear(page: Page, address: string): Heard {
  const heard: Heard = {
    lost: new Set(),
    going: new Set(),
    documents: new Map(),
    errors: 0,
    since: Date.now(),
    loaded: false,
  };
  const asked = new Map<unknown, string>();
  page.listen((method, fields) => {
    const { requestId, type } = fields;
    const lose = (url: string): void => {
      if (drawing.has(String(type)) && heard.lost.size < named.lost)
        heard.lost.add(nameOf(address, url));
    };
    if (method === 'Page.loadEventFired') heard.loaded = true;
    else if (method === 'Runtime.exceptionThrown') heard.errors += 1;
    else if (method === 'Page.javascriptDialogOpening')
      void page.call('Page.handleJavaScriptDialog', { accept: false });
    else if (method === 'Network.requestWillBeSent') {
      asked.set(requestId, String(inner(fields, 'request')['url']));
      if (!endless.has(String(type))) heard.going.add(requestId);
    } else if (method === 'Network.responseReceived') {
      const { status, url } = inner(fields, 'response');
      if (type === 'Document') heard.documents.set(fields['frameId'], Number(status));
      else if (Number(status) >= 400) lose(String(url));
    } else if (method === 'Network.loadingFinished') heard.going.delete(requestId);
    else if (method === 'Network.loadingFailed') {
      heard.going.delete(requestId);
      if (fields['canceled'] !== true) lose(asked.get(requestId) ?? '');
    } else return;
    heard.since = Date.now();
  });
  return heard;
}

/**
 * Makes calls in order and stops at the first that fails.
 * @param page The page.
 * @param calls The calls.
 * @returns The last answer, or the first failure.
 */
async function all(
  page: Page,
  calls: readonly (readonly [method: string, parameters: Fields])[],
): Promise<Answer> {
  let answer: Answer = { ok: true, value: {} };
  for (const [method, parameters] of calls) {
    answer = await page.call(method, parameters);
    if (!answer.ok) return answer;
  }
  return answer;
}

/**
 * Runs a script in the page and waits for it.
 * @param page The page.
 * @param expression The script.
 * @returns Its value, or why it failed.
 */
async function run(page: Page, expression: string): Promise<Answer> {
  const parameters = { expression, returnByValue: true, awaitPromise: true };
  const answer = await page.call('Runtime.evaluate', parameters);
  if (!answer.ok) return answer;
  if (answer.value['exceptionDetails'] !== undefined)
    return { ok: false, reason: String(inner(answer.value, 'exceptionDetails')['text']) };
  return { ok: true, value: inner(inner(answer.value, 'result'), 'value') };
}

/**
 * Picks the links a walk can follow: paths of this site a browser opens as a page, each once.
 * @param links What the page gave.
 * @returns The paths.
 */
function followed(links: unknown): string[] {
  const given: readonly unknown[] = Array.isArray(links) ? links : [];
  const paths = given.filter(
    (link): link is string =>
      typeof link === 'string' &&
      /^\/(?!\/)[\x21-\x7e]{0,299}$/.test(link) &&
      (/\.html?$/i.test(link) || !/\.[^/]*$/.test(link)),
  );
  return [...new Set(paths)].slice(0, named.links);
}

/**
 * Takes the picture of the whole page, up to the tallest.
 * @param page The page.
 * @returns The picture in base64, or why not.
 */
async function pictureOf(page: Page): Promise<Answer> {
  const layout = await page.call('Page.getLayoutMetrics');
  if (!layout.ok) return layout;
  const tall = Math.ceil(Number(inner(layout.value, 'cssContentSize')['height']));
  const height = Math.max(
    1,
    Math.min(Number.isFinite(tall) ? tall : viewport.height, limits.height),
  );
  const clip = { x: 0, y: 0, width: viewport.width, height, scale: 1 };
  const picture = { format: 'png', captureBeyondViewport: true, clip };
  return page.call('Page.captureScreenshot', picture);
}

/**
 * Says why a page that answered has no picture.
 * @param path The path that was asked for.
 * @param status The status it answered.
 * @param facts What its script read.
 * @param text Its text.
 * @returns The reason, or null when it may be shown.
 */
function reasonOf(path: string, status: number, facts: Fields, text: string): Withheld | null {
  if (status !== 200) return 'status';
  if (facts['asks'] === true && facts['path'] !== path.split('?')[0]) return 'login';
  if (facts['blank'] === true) return 'blank';
  if (Buffer.byteLength(text) > limits.text) return 'large';
  return unfilled.test(text) ? 'template' : null;
}

/**
 * Opens a page, with its motion, clock and chance stopped, and waits until it is quiet and at rest.
 * @param page The browser's page.
 * @param url The page's address.
 * @param waits How long to wait.
 * @param heard What the page does.
 * @returns The browser's answer to opening it, or the first failure.
 */
async function opened(page: Page, url: string, waits: Waits, heard: Heard): Promise<Answer> {
  const features = [
    { name: 'prefers-reduced-motion', value: 'reduce' },
    { name: 'prefers-color-scheme', value: 'light' },
  ];
  const gone = await all(page, [
    ['Page.enable', {}],
    ['Network.enable', {}],
    ['Runtime.enable', {}],
    ['Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false }],
    ['Emulation.setEmulatedMedia', { features }],
    ['Page.addScriptToEvaluateOnNewDocument', { source: freeze }],
    ['Page.navigate', { url }],
  ]);
  if (!gone.ok) return gone;
  const until = Date.now() + waits.settle;
  await quiet(heard, waits, until);
  const rested = await run(page, rest);
  if (!rested.ok) return rested;
  await quiet(heard, waits, Math.max(until, Date.now() + waits.settle / 5));
  return gone;
}

/**
 * Waits until a page loaded and asked for nothing for a while, or its time to settle is over.
 * @param heard What the page does.
 * @param waits How long to wait.
 * @param until When its time is over.
 */
async function quiet(heard: Heard, waits: Waits, until: number): Promise<void> {
  const busy = (): boolean =>
    !heard.loaded || heard.going.size > 0 || Date.now() - heard.since < waits.quiet;
  while (Date.now() < until && busy()) await sleep(Math.min(50, waits.quiet));
}

/**
 * Looks at an open page: what it answered and reads, and its picture when it may be shown.
 * @param page The browser's page.
 * @param path The path that was asked for.
 * @param frame The page's own frame.
 * @param heard What the page does.
 * @returns What was seen, or why the browser could not draw it.
 */
async function drawnPage(page: Page, path: string, frame: unknown, heard: Heard): Promise<Drawn> {
  const got = await run(page, read);
  if (!got.ok) return got;
  const text = String(got.value['text']);
  const status = heard.documents.get(frame) ?? 0;
  const withheld = reasonOf(path, status, got.value, text);
  const seen = {
    status,
    lost: [...heard.lost],
    errors: heard.errors,
    text: withheld === 'large' ? '' : text,
    links: followed(got.value['links']),
  };
  if (withheld !== null) return { ok: true, glance: { ...seen, withheld, picture: undefined } };
  const taken = await pictureOf(page);
  if (!taken.ok) return taken;
  const picture = new Uint8Array(Buffer.from(String(taken.value['data']), 'base64'));
  const large = picture.byteLength > limits.picture;
  const shown = large
    ? ({ withheld: 'large', picture: undefined } as const)
    : ({ withheld: null, picture } as const);
  return { ok: true, glance: { ...seen, ...shown } };
}

/**
 * Looks at one page within its time; one that takes longer, or that the browser refuses, has no picture.
 * @param page The browser's page, used for this page alone.
 * @param address The site's address.
 * @param path The page's path.
 * @param waits How long to wait.
 * @param trouble Hears why the browser could not draw a page.
 * @returns What was seen.
 */
export async function glanced(
  page: Page,
  address: string,
  path: string,
  waits: Waits,
  trouble: (reason: string) => void = () => undefined,
): Promise<Glance> {
  const heard = hear(page, address);
  const late = sleep(waits.page).then(() => undefined);
  const work = async (): Promise<Drawn> => {
    const gone = await opened(page, `${address}${path}`, waits, heard);
    return gone.ok ? drawnPage(page, path, gone.value['frameId'], heard) : gone;
  };
  const drawn = await Promise.race([work(), late]);
  if (drawn?.ok === true) return drawn.glance;
  if (drawn !== undefined) trouble(drawn.reason);
  return missedPage(drawn === undefined ? 'late' : 'failed', heard);
}

/**
 * Says what is known of a page with no picture that was never read.
 * @param withheld Why it has none.
 * @param heard What it did, if it was opened.
 * @returns What was seen.
 */
export function missedPage(
  withheld: 'late' | 'failed',
  heard: Pick<Heard, 'lost' | 'errors'> = { lost: new Set(), errors: 0 },
): Glance {
  const { errors } = heard;
  const lost = [...heard.lost];
  return { status: 0, picture: undefined, withheld, lost, errors, text: '', links: [] };
}
