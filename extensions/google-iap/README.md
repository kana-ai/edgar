# Google IAP

Signs in every request to `edgard` when it runs behind Google Cloud's Identity-Aware Proxy (IAP). It works the same for the browser, the command line and MCP.

## What it gives

- **Authentication:** reads the `x-goog-iap-jwt-assertion` header and checks the signed token in it: an ES256 signature against IAP's public keys, the issuer `https://cloud.google.com/iap`, your backend service as the audience, the time window, a Google account (not an external identity), and the domain when `domains` is set.
- A signed-in email then gets its role from `[access]` in `edgar.toml`.

Without an authentication extension, `edgard`'s HTTP API refuses every request.

## Options

| Option    | Default            | What it is                                                                                 |
| --------- | ------------------ | ------------------------------------------------------------------------------------------ |
| `domains` | any Google account | 1 to 10 Google Workspace domains, such as `example.com`. Only accounts in them are let in. |

## Variables

| Variable              | Secret | Required | What it is                                                                                                               |
| --------------------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------------ |
| `GOOGLE_IAP_AUDIENCE` | no     | yes      | `/projects/<project number>/global/backendServices/<backend service id>`, from the IAP settings of your backend service. |

## Hosts

`www.gstatic.com` only, for IAP's public keys at `https://www.gstatic.com/iap/verify/public_key-jwk`. It fetches them with a 5 second timeout, a 64 KB size cap and no redirects, keeps them for an hour, and serves keys up to 24 hours old while a fetch fails.

## Mount it

```ts
import { defineConfig } from '@edgar/core';
import { googleIap } from '@edgar/extension-google-iap';

export default defineConfig({
  extensions: [googleIap({ domains: ['example.com'] })],
});
```

A mount can read its audience under another name:

```ts
googleIap(
  { domains: ['example.com'] },
  { environment: { GOOGLE_IAP_AUDIENCE: 'PRODUCTION_IAP_AUDIENCE' } },
);
```

## Limits

- `edgar doctor` fails when `[access] default_role` is `admin` and `domains` is empty, and warns when `EDGAR_HOST` is not a loopback address.
- It proves who sent a request only when nothing reaches `edgard` except through IAP. Keep `edgard` on loopback behind the IAP-protected load balancer.
- The local socket (`EDGAR_SOCKET`) does not go through it.

More: [Google IAP guide](../../docs/guides/google-iap.md), [Self-hosting](../../docs/operating/self-hosting.md) and the `error_iap_*` codes in [Error codes](../../docs/reference/errors.md#google-iap-extension).
