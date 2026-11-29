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

| Option                 | Default | Meaning                                                                                                                                                                                                                                                                                                       |
| ---------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assets`               | `{}`    | A map from a failing resource's name (case aside) to a project name or alias. At most 200. A name is tried whole, then without an image tag or digest (`:1.2`, `@sha256:...`) or a pull request number (`#12`), then by the last path segment of that. A resource not in the map routes by that last segment. |
| `defaultProject`       | none    | The project a test falls back to when no label or text routes it, before the workspace's `default_project`. A test whose resources were not read gets only this.                                                                                                                                              |
| `internalRepositories` | `[]`    | Repositories, as `owner/name`, whose resources are left out of a test, such as tooling that never reaches production. A test that fails only on them is not raised. At most 50.                                                                                                                               |

```ts
vanta({
  assets: { 'registry/images/payments': 'api' },
  defaultProject: 'infra',
  internalRepositories: ['acme/tools'],
});
```

## Environment

| Variable              | Required | Meaning                                                                                    |
| --------------------- | -------- | ------------------------------------------------------------------------------------------ |
| `VANTA_CLIENT_ID`     | yes      | The client id of a Manage Vanta API application. EDGAR asks only for `vanta-api.all:read`. |
| `VANTA_CLIENT_SECRET` | yes      | The secret of that application. Do not share the application with another service.         |

The extension may reach only `api.vanta.com`.

## What it does

It sweeps every test, page by page. The first sweep stores the tests that fail today as history and starts no run. Later sweeps raise each test that flipped. Vanta's text is fenced as untrusted data. Each test is labelled `svc:<project>` for every failing resource read, and `default:<project>` when `defaultProject` is set, so several projects can share one mount through [`[routing]`](../reference/configuration.md#routing).

A test is written by `finding:vanta`, not a person, so by default it starts a read-only run. Set `trust = "team"` on the feeder to let its tests start team runs that may open a pull request. The finding text stays fenced as untrusted data inside the prompt, so it never becomes an instruction; `trust` decides only whether the run may push a branch and open a draft pull request, and a person still merges.

Closing a finding in Vanta once its fix merges is not yet built: EDGAR has no write path to Vanta. Limits and endpoints are in the package's [README](../../extensions/vanta/README.md).

## When something fails

| You see                       | What to do                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| `error_vanta_unauthenticated` | The secret was rotated, or another service minted a token for the same application. |
| `error_vanta_denied`          | Use an application that may request `vanta-api.all:read`.                           |
| `error_vanta_rate_limited`    | Vanta allows 50 calls a minute. Poll less often.                                    |

Every code is in [Error codes](../reference/errors.md#vanta-extension).
