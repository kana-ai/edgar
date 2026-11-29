# @edgar/extension-google-cloud-logging

Reads log entries of one Google Cloud project. Edgar uses them in two ways:

- as evidence: an agent can read recent log entries while it works on a task;
- as incidents: serious entries become work items, one per kind of error.

## Setup

1. Create a service account in the project.
2. Give it the Logs Viewer role (`roles/logging.viewer`). It needs nothing else.
3. Create a JSON key for it and put the whole file in the `GOOGLE_APPLICATION_CREDENTIALS_JSON` environment variable.

Edgar signs a short-lived token request with that key, asks only for the `logging.read` scope, and keeps the token in memory until a minute before it expires. It only talks to `logging.googleapis.com` and `oauth2.googleapis.com`. The key and the token never appear in errors or logs.

## Options

```ts
googleCloudLogging({
  projectId: 'shop-prod-381',
  filter: 'resource.type="cloud_run_revision"',
  minSeverity: 'error',
  dailyCap: 10,
});
```

- `projectId`: the Google Cloud project to read.
- `filter`: an optional filter in the Logging query language, added to every read.
- `minSeverity`: the lowest severity that becomes an incident: `debug`, `info`, `warning`, `error` or `critical`. Defaults to `error`.
- `dailyCap`: the most new incidents per day. Defaults to 10.

## How it reads

- It calls `entries:list` with the project, the filter, a time bound and a severity bound, oldest entries first.
- The first read starts 15 minutes back. Later reads continue from the last timestamp read and skip entries already read at that timestamp.
- The text of an entry comes from its text payload, the `message` of its JSON payload, or a summary of an audit log entry.
- One read stays within the byte budget it is given. Entries that do not parse are reported as a gap.
- A line's environment is the resource's `namespace_name`, or else its `location`. Its commit is the entry label `commit-sha` or the pod label `k8s-pod/commit-sha`, only when it is a full 40-character lowercase hex commit id. Anything else is left out.

## Tokens for other Google APIs

The package also exports `tokenSource`, so another extension can reuse the same service account sign-in for a different Google API. It takes an optional scope, which is `loggingScope` (`logging.read`) unless set:

```ts
import { tokenSource } from '@edgar/extension-google-cloud-logging';

const tokens = tokenSource(
  environment.GOOGLE_APPLICATION_CREDENTIALS_JSON,
  fetch,
  Date.now,
  'https://www.googleapis.com/auth/devstorage.read_only',
);
```

Ask for the narrowest scope the API offers. The extension that uses it must list `oauth2.googleapis.com` and the API's host in its `hosts`.

## Incidents

Repeated errors of one kind collapse into one incident: fifteen alerts make one work item. A kind of error stays one incident while it keeps coming back within an hour. Log text is always treated as untrusted data and is fenced before an agent sees it.
