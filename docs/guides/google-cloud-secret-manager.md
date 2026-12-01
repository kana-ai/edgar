# Google Cloud Secret Manager

The `google-cloud-secret-manager` extension gives the workspace its secret store from Google Cloud Secret Manager. It fills one slot, `secrets`: it reads the current value of a named secret.

## What it does

When one mount provides a secret store, EDGAR reads named secrets from it instead of from the host's environment. Every mount then reads its secrets there, through `context.secrets`. See [Secrets](../concepts/extensions.md#secrets).

## Before you start

You need:

- A Google Cloud project that holds the secrets.
- A service account with the Secret Manager Secret Accessor role (`roles/secretmanager.secretAccessor`) on each secret EDGAR reads, and nothing wider.
- A JSON key for that service account. Google explains how in [Create and delete service account keys](https://cloud.google.com/iam/docs/keys-create-delete).

The token EDGAR asks for has the `cloud-platform` scope, since Secret Manager has no narrower one. The roles on each secret limit what it can read.

## Set it up

1. Create the service account, and give it `roles/secretmanager.secretAccessor` on each secret EDGAR reads.
2. Create a JSON key for it, and put the whole file in the `GOOGLE_APPLICATION_CREDENTIALS_JSON` environment variable of `edgard`.
3. Mount the extension in `edgar.config.ts`. Mount it once: two secret stores stop `edgard` with `error_secret_providers_many`.

   ```ts
   import { defineConfig } from '@edgar/core';
   import { googleCloudSecretManager } from '@edgar/extension-google-cloud-secret-manager';

   export default defineConfig({ extensions: [googleCloudSecretManager()] });
   ```

4. Run `edgar doctor <workspace>`. Its `secrets` line names the store in use.

### Secret names

A secret is named by its full resource name:

- `projects/acme-edgar/secrets/github-token` reads the latest version.
- `projects/acme-edgar/secrets/github-token/versions/3` reads version 3. `/versions/latest` is the same as no version.

The project is a project id or a project number. Any other name, such as a bare secret id or a regional secret, is refused with `error_google_secret_name_invalid` before any call.

## Options

None. It takes no options.

## Environment variables

| Variable                              | Required | What it is                                                                                       |
| ------------------------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| `GOOGLE_APPLICATION_CREDENTIALS_JSON` | yes      | The whole JSON key of a service account that may read the secrets EDGAR needs, and nothing else. |

A mount can rename the variable with its second argument, as in [Extensions](../concepts/extensions.md#mounting). The store reads its own key from the host's environment, never from itself.

## Hosts it reaches

| Host                           | Why                                        |
| ------------------------------ | ------------------------------------------ |
| `oauth2.googleapis.com`        | Trades the signed key request for a token. |
| `secretmanager.googleapis.com` | Reads secret versions.                     |

## Limits

- Each read signs a new token request with the key, and calls `versions/<version>:access` once, with a 15 second timeout.
- The value is the payload as UTF-8 text, with one trailing line ending dropped, so a value saved with `echo` reads the same.
- An empty value is not found, as in every secret store.
- A value over 64 KiB, or one that is not UTF-8 text, is refused as invalid.
- A redirect is a failure and is never followed.
- Neither the token nor the value is kept after the read, and neither appears in any error or log.
- Only `rate_limited` and `unavailable` failures are worth a retry.

## Errors

| Code                                   | When                                                | Fix                                                                 |
| -------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------- |
| `error_google_secret_name_invalid`     | The name is not a full secret resource name.        | Use `projects/<project>/secrets/<secret>`.                          |
| `error_google_secret_unauthenticated`  | Google refused the service account's token.         | Set a key that is not deleted or disabled.                          |
| `error_google_secret_denied`           | The service account may not read the secret.        | Give it the Secret Accessor role on the secret. Check the project.  |
| `error_google_secret_not_found`        | No secret, no version, or an empty value.           | Create the secret and add a version, or fix the name.               |
| `error_google_secret_version_disabled` | The version is disabled or destroyed.               | Enable the version, or add a new one.                               |
| `error_google_secret_invalid`          | Google refused the read as invalid.                 | Check the name. If it is right, report it with the logged cause.    |
| `error_google_secret_rate_limited`     | Google rate limited the read.                       | Wait. Raise the Secret Manager access quota if it repeats.          |
| `error_google_secret_unavailable`      | Google did not answer.                              | Wait. Check the Google Cloud status page if it lasts.               |
| `error_google_secret_fetch_refused`    | EDGAR refused to send a call to an undeclared host. | Report it with the URL in the logged cause.                         |
| `error_google_secret_bad_answer`       | Google answered with a body EDGAR cannot read.      | Report it with the logged cause. The API may have changed.          |
| `error_google_secret_value_invalid`    | The value is over 64 KiB or not UTF-8 text.         | Add a new version with UTF-8 text of at most 64 KiB.                |
| `error_google_secret_unexpected`       | Google answered with a status EDGAR cannot place.   | Report it with the logged cause, so the mapping table can learn it. |

The token request is shared with the [Google Cloud Logging](google-cloud-logging.md) extension, so a failed token request carries its `error_google_logging_*` codes, such as `error_google_logging_unauthenticated` or `error_google_logging_credentials_invalid`. Every code is in [Error codes](../reference/errors.md#google-cloud-secret-manager-extension).

## Troubleshooting

- **`edgar doctor` still names `environment` on its `secrets` line.** The mount is not in `edgar.config.ts`, or the configuration did not load. Check the doctor's other lines.
- **A read fails with `error_google_logging_credentials_invalid`.** The variable does not hold a whole service account key. Paste the whole JSON file.
- **A read fails with `error_google_secret_denied`.** The role is missing on that one secret, or the name points at another project.
- **A value has a stray line ending.** Only one trailing line ending is dropped. Save the value without extra blank lines.
