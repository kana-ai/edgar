import { refusalStatus } from '@edgar/contracts';
import { requestClient } from '#web/library/api/client';

/**
 * Forwards the browser's long poll to edgard's event feed as the person asking, passing on only where to read from and how long to wait, so edgard itself is never reached from the browser.
 * @param request The browser's request, with `after` and `wait` in its query.
 * @returns The feed's news as JSON, or an empty answer under the refusal's status.
 */
export async function GET(request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const after = query.get('after');
  const client = await requestClient();
  const outcome = await client.call(
    'events',
    { ...(after === null ? {} : { after }), wait: query.get('wait') ?? 0 },
    request.signal,
  );
  if (!outcome.ok) return new Response(null, { status: refusalStatus[outcome.error.code] });
  return Response.json(outcome.value);
}
