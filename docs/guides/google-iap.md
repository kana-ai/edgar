# Google IAP

The `google-iap` extension signs in every request to `edgard` when it runs behind Google Cloud's Identity-Aware Proxy (IAP). It gives an **authentication** capability. It proves who sent each request, for the browser, the command line and MCP alike.

Without an authentication extension, `edgard`'s HTTP API refuses every request.

## The smallest example

```ts
import { defineConfig } from '@edgar/core';
import { googleIap } from '@edgar/extension-google-iap';

export default defineConfig({
  extensions: [googleIap({ domains: ['example.com'] })],
});
```

```text
GOOGLE_IAP_AUDIENCE=/projects/123456789/global/backendServices/987654321
```

## Options

| Option    | Default            | Meaning                                                                                             |
| --------- | ------------------ | --------------------------------------------------------------------------------------------------- |
| `domains` | any Google account | 1 to 10 Google Workspace domains, such as `example.com`. Only accounts in these domains are let in. |

## Environment

| Variable              | Required | Meaning                                                                                                                  |
| --------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------ |
| `GOOGLE_IAP_AUDIENCE` | yes      | `/projects/<project number>/global/backendServices/<backend service id>`, from the IAP settings of your backend service. |

## What it checks

It reads one header, `x-goog-iap-jwt-assertion`, and checks the signed token in it:

- the signature, with ES256 only, against IAP's current public keys;
- that IAP issued it, for your backend service;
- that it is not expired and not dated in the future;
- that it names a Google account, not an external identity;
- that the account is in one of `domains`, when you set them.

A signed-in email then gets its role from `[access]` in `edgar.toml`.

## Keep it safe

- `edgar doctor` fails when `[access] default_role` is `admin` and `domains` is empty: that would let every Google account in as admin.
- `edgar doctor` warns when `EDGAR_HOST` is not a loopback address. Put `edgard` behind the load balancer that IAP protects, and do not let anything reach it another way.
- The web console forwards only this header to `edgard`.

## When something fails

| You see                       | What to do                                                                                |
| ----------------------------- | ----------------------------------------------------------------------------------------- |
| `error_iap_assertion_missing` | The request did not come through IAP. Reach EDGAR only through the IAP-protected address. |
| `error_iap_audience_refused`  | Fix `GOOGLE_IAP_AUDIENCE` to match the backend service.                                   |
| `error_iap_domain_refused`    | The account is not in `domains`. Add the domain, or sign in with another account.         |
| `error_iap_keys_unavailable`  | EDGAR could not fetch IAP's public keys. Check outbound https.                            |

Every code is in [Error codes](../reference/errors.md#google-iap-extension). For a full setup, see [Self-hosting](../operating/self-hosting.md).
