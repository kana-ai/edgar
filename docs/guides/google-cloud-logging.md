# Google Cloud Logging

The `google-cloud-logging` extension reads the log entries of one Google Cloud project with a service account key. It gives two capabilities:

- **logs**, to read log entries as evidence;
- a **feeder** that turns error storms into incidents, as work items.

## The smallest example

```ts
import { googleCloudLogging } from '@edgar/extension-google-cloud-logging';

googleCloudLogging({ projectId: 'acme-production', minSeverity: 'error' });
```

## Options

| Option        | Default  | Meaning                                                                             |
| ------------- | -------- | ----------------------------------------------------------------------------------- |
| `projectId`   | required | The Google Cloud project id.                                                        |
| `filter`      | none     | A Cloud Logging filter, 1 to 2000 characters.                                       |
| `minSeverity` | `error`  | The lowest severity that counts: `debug`, `info`, `warning`, `error` or `critical`. |
| `dailyCap`    | `10`     | The most new incidents a day, 1 to 1000.                                            |

## Environment

| Variable                              | Required | Meaning                                                                         |
| ------------------------------------- | -------- | ------------------------------------------------------------------------------- |
| `GOOGLE_APPLICATION_CREDENTIALS_JSON` | yes      | A service account key, as JSON text. Give the account read access to logs only. |

The extension may reach only `logging.googleapis.com` and `oauth2.googleapis.com`.

## What it does

The feeder works like the [Docker](docker.md) one: lines of one kind stay one incident while they keep coming within 60 minutes, with at most `dailyCap` new incidents a day. Each work item links to the project's logs in the Google Cloud console with an "Open in Cloud Logging" link, and its title reads like `Cloud Logging · nightly_sync: Container exited with code 1`, never with an id or a fingerprint. The full log lines are in the body, fenced. An Admin sees every kind of error the log feeders brought in on the console's Errors page: how many times and in how many incidents it was seen, when first and last, and what EDGAR did about its newest incident, kept to one log feeder or project if they choose. The API is `GET /v1/errors`.

Each log line also says where it ran and on which build, when the entry carries it, so EDGAR can later tell whether a fix reached that build. The environment is the resource's Kubernetes namespace (`namespace_name`), or else its location (`location`, such as the region of a Cloud Run service). Use the same names your releases extension uses for its environments. The commit is the entry label `commit-sha`, or the pod label `k8s-pod/commit-sha` on GKE, and only when it is a full 40-character commit id in lowercase hex. Anything else is left out, never guessed. Each incident item carries the environment and the commit of its newest line as `environment` and `seenCommit`, so EDGAR can tell whether a fix reached the build that wrote it.

## Let incidents open pull requests

An incident has no human author, so by default it starts a read-only run: EDGAR answers with a plan and changes no code. When the logs come from your own services, set `trust = "team"` on the feeder in the project file:

```toml
[[feeders]]
mount = "google-cloud-logging"
workflow = "card.to-pr"
trust = "team"
```

Its incidents then start team runs that may open a pull request. The log text stays fenced as untrusted, and a person still merges. `trust = "team"` never lifts an item a person wrote: `edgard` refuses to start with `error_feeder_trust_needs_logs` when the feeder's mount has no `logs` capability. See [Configuration](../reference/configuration.md#feeders).

## When something fails

| You see                                    | What to do                                                                         |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| `error_google_logging_credentials_invalid` | The variable is not a service account key EDGAR can use. Paste the whole JSON key. |
| `error_google_logging_denied`              | Give the service account read access to logs.                                      |
| `error_google_logging_unauthenticated`     | The key was revoked. Make a new one.                                               |

Every code is in [Error codes](../reference/errors.md#google-cloud-logging-extension).
