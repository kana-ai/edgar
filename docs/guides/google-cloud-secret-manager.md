# Google Cloud Secret Manager

The `google-cloud-secret-manager` extension gives the workspace its secret store from Google Cloud Secret Manager. It has one capability, **secrets**: it reads the current value of a named secret. When one mount provides a secret store, EDGAR reads named secrets from it instead of from the host's environment.

## The smallest example

```ts
import { googleCloudSecretManager } from '@edgar/extension-google-cloud-secret-manager';

googleCloudSecretManager();
```

It takes no options.

## Environment

| Variable                              | Required | Meaning                                                                                                                       |
| ------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `GOOGLE_APPLICATION_CREDENTIALS_JSON` | yes      | A service account key, as JSON text. Give the account the Secret Accessor role on each secret EDGAR reads, and nothing wider. |

The extension may reach only `oauth2.googleapis.com` and `secretmanager.googleapis.com`.

## Secret names

A secret is named by its full resource name, such as `projects/acme-edgar/secrets/github-token`, which reads the latest version, or `projects/acme-edgar/secrets/github-token/versions/3`, which reads version 3. The project is a project id or a project number. Any other name is refused with `error_google_secret_name_invalid` before any call.

## What it does

Each read asks Google for a new token and reads the version once, with a 15 second timeout. The value is the payload as UTF-8 text, with one trailing line ending dropped. An empty value is not found, as in every secret store. A value over 64 KiB, or one that is not UTF-8 text, is refused as invalid. Neither the token nor the value is kept after the read, and neither appears in any error or log.

## When something fails

| You see                                | What to do                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------------- |
| `error_google_secret_not_found`        | Create the secret and add a version, or fix the name.                            |
| `error_google_secret_version_disabled` | Enable the version, or add a new one.                                            |
| `error_google_secret_denied`           | Give the service account the Secret Accessor role on the secret.                 |
| `error_google_logging_unauthenticated` | Google refused the key when EDGAR asked for a token. Make a new key.             |
| `error_google_secret_rate_limited`     | Wait; EDGAR may read again. Raise the Secret Manager access quota if it repeats. |

The token request is shared with the [Google Cloud Logging](google-cloud-logging.md) extension, so a failed token request carries its `error_google_logging_*` codes. Every code is in [Error codes](../reference/errors.md#google-cloud-secret-manager-extension).
