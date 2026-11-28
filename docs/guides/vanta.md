# Vanta

The `vanta` extension turns failing Vanta tests into work items. It is a **feeder** and only reads. A test that needs attention opens a work item with its failing resources and its remediation text; when it passes again, the work item is archived.

## The smallest example

```ts
import { vanta } from '@edgar/extension-vanta';

vanta();
```

```toml
[[feeders]]
mount = "vanta"
workflow = "card.to-pr"
```

## Options

None.

## Environment

| Variable              | Required | Meaning                                                                                    |
| --------------------- | -------- | ------------------------------------------------------------------------------------------ |
| `VANTA_CLIENT_ID`     | yes      | The client id of a Manage Vanta API application. EDGAR asks only for `vanta-api.all:read`. |
| `VANTA_CLIENT_SECRET` | yes      | The secret of that application. Do not share the application with another service.         |

The extension may reach only `api.vanta.com`.

## What it does

It sweeps every test, page by page. The first sweep stores the tests that fail today as history and starts no run. Later sweeps raise each test that flipped. Vanta's text is fenced as untrusted data. An item has no person as author, so it starts a read-only run unless your access rules say otherwise. Limits and endpoints are in the package's [README](../../extensions/vanta/README.md).

## When something fails

| You see                       | What to do                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| `error_vanta_unauthenticated` | The secret was rotated, or another service minted a token for the same application. |
| `error_vanta_denied`          | Use an application that may request `vanta-api.all:read`.                           |
| `error_vanta_rate_limited`    | Vanta allows 50 calls a minute. Poll less often.                                    |

Every code is in [Error codes](../reference/errors.md#vanta-extension).
