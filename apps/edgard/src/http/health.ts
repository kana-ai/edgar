import type { Check } from '@edgar/doctor';

/**
 * Answers 200 when every check passes and 503 otherwise, naming only the failing checks.
 * @param check Runs the live checks.
 * @returns The response.
 */
export async function health(check: () => Promise<readonly Check[]>): Promise<Response> {
  const checks = await check();
  const failing = [
    ...new Set(checks.filter((entry) => entry.status === 'fail').map((entry) => entry.name)),
  ];
  return Response.json(
    { ok: failing.length === 0, failing },
    { status: failing.length === 0 ? 200 : 503 },
  );
}
