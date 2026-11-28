'use client';

import { Failure } from '#web/components/shell/states';

/**
 * Any page that broke while it was drawn.
 * @param props The error, with the id the server logged it under, and the retry.
 * @returns The failure page.
 */
export default function Error(props: {
  readonly error: Error & { readonly digest?: string };
  readonly reset: () => void;
}) {
  return <Failure digest={props.error.digest} onRetry={props.reset} />;
}
