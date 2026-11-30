/** The Secret Manager API that serves global secrets. */
const api = 'https://secretmanager.googleapis.com/v1';

/** A global secret's resource name: a project id or number, a secret id, and an optional version number or `latest`. */
const secretName =
  /^projects\/(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[1-9][0-9]{0,18})\/secrets\/[\w-]{1,255}(?:\/versions\/(?:[1-9][0-9]{0,18}|latest))?$/;

/**
 * Builds the URL that accesses a secret's version, the latest one when the name names none.
 * @param name The resource name, such as `projects/acme/secrets/github-token` or `.../versions/3`.
 * @returns The access URL, or undefined when the name is not a global secret's resource name.
 */
export function accessUrl(name: string): string | undefined {
  if (!secretName.test(name)) return undefined;
  const version = name.includes('/versions/') ? name : `${name}/versions/latest`;
  return `${api}/${version}:access`;
}
