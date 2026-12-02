/** What every redacted value is replaced with. */
export const redactedMark = '[redacted]';

/**
 * The one list of key shapes, each with a fixed prefix or frame, so a match is almost never anything but a key: transcripts redact every match, and the push scan refuses a diff that adds one.
 * A private key block runs from its BEGIN line to its END line across lines, or, cut short, through the base64 that follows; a service account's private_key value is matched inside JSON text.
 */
export const keyShapes = {
  github: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/,
  aws: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  private_key:
    /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----(?:[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|[A-Za-z0-9+/=\s\\]*)/,
  service_account: /(?<="private_key"\s*:\s*")(?:[^"\\]|\\.){32,}/,
  slack: /\b(?:xox[abprs]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,})/,
  anthropic: /\bsk-ant-[A-Za-z0-9_-]{20,}/,
  openai: /\bsk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{48})/,
  linear: /\blin_(?:api|oauth)_[A-Za-z0-9]{32,}/,
  google: /\bAIza[0-9A-Za-z_-]{35}/,
  stripe: /\b[rs]k_live_[0-9A-Za-z]{24,}/,
  npm: /\bnpm_[A-Za-z0-9]{36}/,
  edgar_pat: /\bedgar_pat_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/,
} as const satisfies Record<string, RegExp>;

/** The name of one key shape. */
export type KeyRule = keyof typeof keyShapes;

/** Every key shape, plus a bearer header value and the password of a URL's user part, which have no fixed prefix and so are redacted but never refuse a push. */
const redacted: readonly RegExp[] = [
  ...Object.values(keyShapes),
  /Bearer\s+[A-Za-z0-9._~+/-]{16,}=*/,
  /(?<=\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/:@]*:)[^\s/@]+(?=@)/,
].map((shape) => new RegExp(shape, 'g'));

/** Turns any value into a redacted copy that is safe to journal. */
export type Redact = (value: unknown) => unknown;

/**
 * Redacts one text: every known secret value, then every known key shape.
 * @param text The text.
 * @param secrets The secret values, longest first.
 * @returns The redacted text.
 */
function redactText(text: string, secrets: readonly string[]): string {
  const valued = secrets.reduce(
    (current, secret) => current.replaceAll(secret, redactedMark),
    text,
  );
  return redacted.reduce((current, shape) => current.replace(shape, redactedMark), valued);
}

/**
 * Walks a value: texts are redacted, arrays and plain objects copied, and an error becomes its name, message and redacted cause chain.
 * @param value The value.
 * @param secrets The secret values, longest first.
 * @param seen The objects on the current path, so a cycle ends.
 * @returns The redacted copy.
 */
function walk(value: unknown, secrets: readonly string[], seen: ReadonlySet<object>): unknown {
  if (typeof value === 'string') return redactText(value, secrets);
  if (typeof value !== 'object' || value === null) return value;
  if (seen.has(value)) return '[cycle]';
  const inside = new Set([...seen, value]);
  if (Array.isArray(value)) return value.map((item: unknown) => walk(item, secrets, inside));
  if (value instanceof Error)
    return {
      name: value.name,
      message: redactText(value.message, secrets),
      cause: walk(value.cause, secrets, inside),
    };
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      redactText(key, secrets),
      walk(item, secrets, inside),
    ]),
  );
}

/**
 * Builds the one redactor a session's transcript and errors go through.
 * @param secrets The credential store's values and the session token.
 * @returns A function that redacts texts, nested JSON and cause chains.
 */
export function redactor(secrets: readonly string[]): Redact {
  const ordered = secrets
    .filter((secret) => secret.length > 0)
    .toSorted((left, right) => right.length - left.length);
  return (value) => walk(value, ordered, new Set());
}
