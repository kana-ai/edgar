import { z } from 'zod';

const loopback: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** The address of an Edgar server: https, or plain http only on a loopback host (127.0.0.1, ::1 or localhost). */
export const EdgarAddress = z
  .url({ protocol: /^https?$/, error: 'use an http or https URL' })
  .refine((value) => {
    const url = URL.parse(value);
    return url !== null && (url.protocol === 'https:' || loopback.has(url.hostname));
  }, 'use an https URL; plain http is only for 127.0.0.1, ::1 or localhost');
