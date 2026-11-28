'use client';

import { toast, Toaster } from '@edgar/ui/feedback';

/**
 * Mounts the app's one toast pile; it lives in the browser.
 * @returns The toaster.
 */
export function Toasts() {
  return <Toaster />;
}

/**
 * Shows one toast: done words, or a failure in the server's sentence.
 * @param title The words.
 * @param failed True for a failure.
 */
export function say(title: string, failed: boolean): void {
  toast({ kind: failed ? 'failed' : 'done', title });
}
