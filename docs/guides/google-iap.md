# Google IAP

The `google-iap` extension signs in every request to `edgard` when it runs behind Google Cloud's Identity-Aware Proxy (IAP). It fills one slot, `authentication`.

## What it does

It proves who sent each request, for the browser, the command line and MCP alike. Without an authentication extension, `edgard`'s HTTP API refuses every request.

It reads one header, `x-goog-iap-jwt-assertion`, and checks the signed token in it:

- the signature, with ES256 only, against IAP's current public keys;
- that IAP issued it (`https://cloud.google.com/iap`), for your backend service;
- that it is not expired and not dated in the future;
- that it names a Google account, not an external identity;
- that the account is in one of `domains`, when you set them.

A signed-in email then gets its role from `[access]` in `edgar.toml`. A person sees only a generic refusal; the log names the exact code.

## Before you start

You need:

- `edgard` behind a Google Cloud HTTPS load balancer with IAP turned on for its backend service. Google explains how in [Enabling IAP for Compute Engine](https://cloud.google.com/iap/docs/enabling-compute-howto).
- The backend service's audience, from the IAP settings: `/projects/<project number>/global/backendServices/<backend service id>`.

## Set it up

1. Turn on IAP for the backend service in front of `edgard`, and copy its audience.
2. Set the audience in the environment of `edgard`:

   ```text
   GOOGLE_IAP_AUDIENCE=/projects/123456789/global/backendServices/987654321
   ```

3. Mount the extension in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { googleIap } from '@edgar/extension-google-iap';

   export default defineConfig({
     extensions: [googleIap({ domains: ['example.com'] })],
   });
   ```

4. Give people their roles in `[access]` of `edgar.toml`. See [Configuration](../reference/configuration.md#access).
5. Keep `edgard` on a loopback address, so nothing reaches it except through the IAP-protected load balancer.
6. Run `edgar doctor <workspace>`.

For a full setup, see [Self-hosting](../operating/self-hosting.md).

## Options

| Option    | Type            | Default            | Allowed values                                          | What it does                            |
| --------- | --------------- | ------------------ | ------------------------------------------------------- | --------------------------------------- |
| `domains` | list of strings | any Google account | 1 to 10 Google Workspace domains, such as `example.com` | Lets in only accounts in these domains. |

Each domain is at most 253 characters, in lowercase.

## Environment variables

| Variable              | Required | What it is                                                                                                               |
| --------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------ |
| `GOOGLE_IAP_AUDIENCE` | yes      | `/projects/<project number>/global/backendServices/<backend service id>`, from the IAP settings of your backend service. |

It is not a secret. A mount can rename the variable with its second argument, as in [Extensions](../concepts/extensions.md#mounting):

```ts
googleIap(
  { domains: ['example.com'] },
  { environment: { GOOGLE_IAP_AUDIENCE: 'PRODUCTION_IAP_AUDIENCE' } },
);
```

## Hosts it reaches

| Host              | Why                                                                        |
| ----------------- | -------------------------------------------------------------------------- |
| `www.gstatic.com` | IAP's public keys, at `https://www.gstatic.com/iap/verify/public_key-jwk`. |

## Limits

- It fetches the public keys with a 5 second timeout, a 64 KiB size cap and no redirects.
- It keeps the keys for an hour, and serves keys up to 24 hours old while a fetch fails.
- It proves who sent a request only when nothing reaches `edgard` except through IAP.
- The local socket (`EDGAR_SOCKET`) does not go through it.
- The web console forwards only this header to `edgard`.
- `edgar doctor` fails when `[access] default_role` is `admin` and `domains` is empty: that would let every Google account in as admin.
- `edgar doctor` warns when `EDGAR_HOST` is not a loopback address.

## Errors

| Code                            | When                                           | Fix                                                          |
| ------------------------------- | ---------------------------------------------- | ------------------------------------------------------------ |
| `error_iap_assertion_missing`   | The request carries no IAP header.             | Reach EDGAR only through the IAP load balancer.              |
| `error_iap_assertion_malformed` | The header is not a well-formed signed token.  | Reach EDGAR only through the IAP load balancer.              |
| `error_iap_algorithm_refused`   | The token is not signed with ES256.            | Reach EDGAR only through the IAP load balancer.              |
| `error_iap_key_unknown`         | No current IAP key has the id the token names. | Reach EDGAR only through the IAP load balancer.              |
| `error_iap_signature_invalid`   | The signature does not match its key.          | Reach EDGAR only through the IAP load balancer.              |
| `error_iap_issuer_refused`      | IAP did not issue the token.                   | Reach EDGAR only through the IAP load balancer.              |
| `error_iap_audience_refused`    | The token is for another backend service.      | Fix `GOOGLE_IAP_AUDIENCE` to match the backend service.      |
| `error_iap_expired`             | The token has expired.                         | Send the request again. IAP signs a new token each time.     |
| `error_iap_issued_in_future`    | The token is dated in the future.              | Synchronise the machine's clock.                             |
| `error_iap_external_identity`   | The token names an external identity.          | Sign in with a Google account of an allowed domain.          |
| `error_iap_domain_refused`      | The account is not in `domains`.               | Add the domain, or sign in with another account.             |
| `error_iap_keys_unavailable`    | EDGAR could not fetch IAP's public keys.       | Check that the machine reaches `www.gstatic.com` over https. |

Every code is in [Error codes](../reference/errors.md#google-iap-extension).

## Troubleshooting

- **Every request is refused.** Read `edgard`'s log for the code. `error_iap_assertion_missing` means the request did not come through IAP.
- **Everyone is refused with `error_iap_audience_refused`.** The audience belongs to another backend service. Copy it again from the IAP settings.
- **One person is refused.** Their account is outside `domains`, or it is an external identity.
- **Refusals after a clock change.** Check that the machine's clock is synchronised.
- **IAP lets a person in, but EDGAR refuses them.** They have no role in the workspace. Give them one in `[access]`, or invite them.
