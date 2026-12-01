import type { FindShare, SharedText } from '../handlers/shares';
import { escapeHtml, renderMarkdown } from './markdown';
import type { Limiter } from './rate';

/** What every shared page carries: HTML that runs no script, loads only https images, is never sniffed, cached or followed by a referrer. */
const pageHeaders = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src https:",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

/** The page's look: the kit's neutral tokens, light and dark, with a dashed rule under the header and nothing boxed. */
const style = `
:root { --canvas: #f8f8f8; --ink: rgba(0, 0, 0, 0.88); --text: rgba(0, 0, 0, 0.61); --muted: rgba(0, 0, 0, 0.58); --rule: rgba(0, 0, 0, 0.1); --well: rgba(0, 0, 0, 0.025); }
@media (prefers-color-scheme: dark) { :root { --canvas: #0c0c0d; --ink: #ededed; --text: rgba(255, 255, 255, 0.7); --muted: rgba(255, 255, 255, 0.5); --rule: rgba(255, 255, 255, 0.12); --well: rgba(255, 255, 255, 0.03); } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--canvas); color: var(--text); font: 14px/1.6 'Inter', ui-sans-serif, system-ui, -apple-system, sans-serif; }
main { max-width: 720px; margin: 0 auto; padding: 24px 16px 64px; }
header { padding-bottom: 16px; margin-bottom: 24px; border-bottom: 1px dashed var(--rule); }
.wordmark { color: var(--ink); font-size: 15px; font-weight: 600; }
h1, h2, h3 { color: var(--ink); line-height: 1.3; }
h1 { font-size: 24px; margin: 24px 0 4px; }
h2 { font-size: 18px; margin: 24px 0 8px; }
h3 { font-size: 15px; margin: 16px 0 8px; }
.meta { color: var(--muted); font-size: 12px; }
a { color: var(--ink); }
strong { color: var(--ink); }
code { font: 12px/1.6 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--well); }
ul { padding-left: 20px; }
`;

/**
 * Writes a page around a body.
 * @param title The page's title, escaped already.
 * @param body The body's HTML.
 * @returns The page.
 */
function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>${style}</style></head><body><main><header><span class="wordmark">edgar</span></header>${body}</main></body></html>`;
}

/**
 * Writes the page of a shared text: its title, when it was shared, and the text in safe markdown, without the heading its title came from.
 * @param shared The shared text.
 * @returns The page.
 */
function sharedPage(shared: SharedText): string {
  const title = escapeHtml(shared.title ?? 'Shared notes');
  const day = shared.createdAt.toISOString().slice(0, 10);
  const meta = `<h1>${title}</h1><p class="meta">Shared on <time datetime="${shared.createdAt.toISOString()}">${day}</time></p>`;
  const text = shared.title === null ? shared.text : shared.text.replace(/^# .*$/m, '');
  return page(title, `${meta}\n${renderMarkdown(text)}`);
}

/**
 * Answers a page that is not served, the same for every reason, so nothing tells a stopped link from one never made.
 * @param status 404, or 429 over the limit.
 * @returns The small page.
 */
function plain(status: number): Response {
  const text = status === 404 ? 'This link does not exist.' : 'Too many requests. Try again soon.';
  return new Response(page('edgar', `<p class="meta">${text}</p>`), {
    status,
    headers: pageHeaders,
  });
}

/**
 * Builds `GET /pub/x/<token>`, which shows a text an extension shared to anyone, with no sign-in, as a small HTML page: only a token not stopped whose text holds no workspace secret, and a 404 for anything else.
 * shortcut: behind a proxy every request has the proxy's address, so the limit counts all requests together, as the public images' limit does.
 * @param options How a token is found, and the limiter per client address.
 * @returns The endpoint.
 */
export function publicShares(options: {
  readonly find: FindShare;
  readonly limiter: Limiter;
}): (request: Request, address: string) => Promise<Response> {
  return async (request, address) => {
    if (!options.limiter.take(address).ok) return plain(429);
    const path = new URL(request.url).pathname;
    const token = path.startsWith('/pub/x/') ? path.slice(7) : '';
    const found = await options.find(token);
    if (!found.ok || found.value === undefined) return plain(404);
    return new Response(sharedPage(found.value), { headers: pageHeaders });
  };
}
