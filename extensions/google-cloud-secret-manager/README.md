# @edgar/extension-google-cloud-secret-manager

Gives the workspace its secret store from Google Cloud Secret Manager. When one mount provides a secret store, EDGAR reads named secrets from it instead of from the host's environment.

## Setup

1. Create a service account in the project that holds the secrets.
2. Give it the Secret Manager Secret Accessor role (`roles/secretmanager.secretAccessor`) on each secret EDGAR reads, and nothing wider.
3. Create a JSON key for it and put the whole file in the `GOOGLE_APPLICATION_CREDENTIALS_JSON` environment variable.

```ts
import { googleCloudSecretManager } from '@edgar/extension-google-cloud-secret-manager';

googleCloudSecretManager();
```

It takes no options. It only talks to `oauth2.googleapis.com` and `secretmanager.googleapis.com`.

## Secret names

A secret is named by its full resource name:

- `projects/acme-edgar/secrets/github-token` reads the latest version;
- `projects/acme-edgar/secrets/github-token/versions/3` reads version 3; `/versions/latest` is the same as no version.

The project is a project id or a project number. Any other name, such as a bare secret id or a regional secret, is refused as invalid before any call.

## How it reads

- Each read signs a new token request with the key, for the `cloud-platform` scope, and calls `versions/<version>:access` once, with a 15 second timeout.
- The value is the payload as UTF-8 text, with one trailing line ending dropped, so a value saved with `echo` reads the same.
- An empty value is not found, as in every secret store. A value over 64 KiB or one that is not UTF-8 text is refused as invalid.
- A redirect is a failure and is never followed.
- Neither the token nor the value is kept after the read, and neither appears in any error or log. The token request comes from `tokenSource` of `@edgar/extension-google-cloud-logging`, so a failed token request carries that extension's codes.

## Failures

Each failure has a `kind` a caller branches on: `not_found` for a missing secret or a disabled or destroyed version, `denied`, `unauthenticated`, `invalid`, and `rate_limited` or `unavailable`, which are the only ones worth a retry. Every code is in [Error codes](../../docs/reference/errors.md#google-cloud-secret-manager-extension).
