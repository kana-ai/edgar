# Google Cloud Logging

The `google-cloud-logging` extension reads the log entries of one Google Cloud project with a service account key. It fills two slots: `logs`, to read log entries as evidence, and a `feeder` that turns error storms into incidents, as work items. It also offers agents a read-only tool, `search`, that searches the project's logs for a text.

## What it does

- An agent can read recent log entries of the project while it works on a task.
- **Log search.** An agent can search the project's logs for a text within a time window of up to 7 days back, with the tool `search`. See [Log search for agents](#log-search-for-agents). A person can run the same search from an MCP client with `logs_query`, or with `edgar logs`, for a project whose `[[investigate]]` entry reads the mount. See [Search a project's logs](mcp.md#search-a-projects-logs).
- Serious entries become incidents. Entries of one kind collapse into one incident: fifteen alerts make one work item.
- Each work item links to the project's logs in the Google Cloud console with an "Open in Cloud Logging" link.
- An Admin sees every kind of error the log feeders brought in on the console's Errors page: how many times and in how many incidents it was seen, when first and last, and what EDGAR did about its newest incident. They can keep the page to one log feeder or project. The API is `GET /v1/errors`.
- Log text is always untrusted. It is fenced before an agent sees it, so it never becomes an instruction.

### Log search for agents

Each mount offers the tool `search`, which an agent calls as `<mountId>__search`, such as `google-cloud-logging__search`. A session holds it when its `AGENT.md` lists that name under `tools`, its run's mode lists it in [`[modes]`](../reference/configuration.md#modes), and its runtime can offer extension tools. Claude Code and the Claude Agent SDK can; Codex cannot yet. `feeder_outside` may not list it. A session uses it to answer a question such as "what caused this error this morning?", since the log lines a session gets when it starts cover only the last few minutes.

| Input          | Required | What it is                                                                              |
| -------------- | -------- | --------------------------------------------------------------------------------------- |
| `text`         | yes      | The text to find anywhere in an entry, 1 to 500 characters, with no control characters. |
| `start`        | no       | The start of the window, an ISO time. Default: 24 hours before the end.                 |
| `end`          | no       | The end of the window, an ISO time. Default: now.                                       |
| `resourceType` | no       | Only entries of this resource type, such as `cloud_run_revision` or `k8s_container`.    |
| `logName`      | no       | Only entries of this log, by its id, such as `run.googleapis.com/stderr` or `stdout`.   |
| `limit`        | no       | The most entries to answer. Default 50, at most 200.                                    |

- It searches only the mount's `projectId`, and adds the mount's `filter` to every search, so it sees no more than the mount reads.
- The text is matched twice: as whole words through Google's log index, with `SEARCH()`, and as one quoted string. Both have the text's quotes and backslashes escaped, so it can never add a filter of its own. The index makes a search of a few days answer in seconds. Without it, Google reads every line of the window. Because the index matches whole words, a text that is only part of a word, such as `ECONNREF`, finds nothing: search for whole words.
- The window reaches at most 7 days back and never past now. A start further back, an end in the future, or a limit above 200 is moved into bounds, and the answer says so in its `notes`. A start that is not before the end answers `invalid`.
- It answers entries newest first. Each has its time, its Google severity, its resource type, its service, its log id and at most 1000 characters of its text. The text is untrusted and fenced like every log line.
- It reads for at most 15 seconds and 20 pages, and keeps the answer under 24 KB. Google may answer pages with no entries while it is still scanning a long window, so the search keeps reading them. When time runs out, it answers the entries it has read so far instead of failing. When it leaves entries out or Google had not finished scanning, `complete` is `false` and a note says why and how to narrow the search, such as with `logName` or `resourceType`. An answer with no entries says that no entries is not proof nothing was logged.
- When Google refuses the service account, it answers `unavailable`; when Google rate limits it, `rate_limited`; when Google refuses the search, `invalid`. None of these fails the session. Any other failure is returned with its code from [Errors](#errors).

To let a team run search the logs, list the tool in its mode and in the agent that answers, such as:

```toml
[modes]
feeder_team = [
  "fs.edit",
  "fs.read",
  "fs.search",
  "logs.read",
  "memory.recall",
  "shell",
  "shell.readonly",
  "shell.scratch",
  "google-cloud-logging__search",
]
```

and add `google-cloud-logging__search` under `tools` in that agent's `AGENT.md`.

## Before you start

You need:

- A Google Cloud project whose logs you want EDGAR to read.
- A service account in that project with the Logs Viewer role (`roles/logging.viewer`). It needs nothing else.
- A JSON key for that service account. Google explains how in [Create and delete service account keys](https://cloud.google.com/iam/docs/keys-create-delete).

EDGAR signs a short-lived token request with the key and asks only for the `logging.read` scope. It keeps the token in memory until a minute before it expires. The key and the token never appear in errors or logs.

## Set it up

1. Create the service account, give it `roles/logging.viewer`, and create a JSON key for it.
2. Put the whole key file in the `GOOGLE_APPLICATION_CREDENTIALS_JSON` environment variable of `edgard`.
3. Mount the extension in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { googleCloudLogging } from '@edgar/extension-google-cloud-logging';

   export default defineConfig({
     extensions: [
       googleCloudLogging({
         projectId: 'acme-production',
         filter: 'resource.type="cloud_run_revision"',
         minSeverity: 'error',
       }),
     ],
   });
   ```

4. To turn incidents into work items, add a feeder to the project file, `projects/<name>/edgar.toml`:

   ```toml
   [[feeders]]
   mount = "google-cloud-logging"
   workflow = "card.to-pr"
   ```

5. Run `edgar doctor <workspace>` to check the options, the variable and the mount.

### Let incidents open pull requests

An incident has no human author, so by default it starts a read-only run: EDGAR answers with a plan and changes no code. When the logs come from your own services, set `trust = "team"` on the feeder:

```toml
[[feeders]]
mount = "google-cloud-logging"
workflow = "card.to-pr"
trust = "team"
```

Its incidents then start team runs that may open a pull request. The log text stays fenced as untrusted, and a person still merges. `trust = "team"` never lifts an item a person wrote. `edgard` refuses to start with `error_feeder_trust_needs_logs` when the feeder's mount has no `logs` capability and its feeder is not machine-written. The Cloud Logging feeder is machine-written, so `trust = "team"` is accepted. See [Configuration](../reference/configuration.md#feeders).

## Options

| Option           | Type   | Default  | Allowed values                                                                                                                                                                                     | What it does                                                                              |
| ---------------- | ------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `projectId`      | string | required | A Google Cloud project id                                                                                                                                                                          | The project to read.                                                                      |
| `filter`         | string | none     | 1 to 2000 characters                                                                                                                                                                               | A filter added to every read.                                                             |
| `minSeverity`    | string | `error`  | `debug`, `info`, `warning`, `error`, `critical`                                                                                                                                                    | The lowest severity that becomes an incident.                                             |
| `dailyCap`       | number | `10`     | A whole number from 1 to 1000                                                                                                                                                                      | The most new incidents a day.                                                             |
| `services`       | table  | `{}`     | At most 200 service names, each with a project name or alias                                                                                                                                       | The project each service's incidents go to.                                               |
| `defaultProject` | string | none     | A project name or alias                                                                                                                                                                            | The project of an incident whose service maps to no project.                              |
| `commitPattern`  | string | none     | A regular expression of 1 to 200 characters with one capture group, no backreference, no repeated group holding a repeat or an `\|`, at most one open-ended repeat, and few enough repeats overall | Finds the build's commit id in an entry's text, when the entry has no `commit-sha` label. |

A project id is 6 to 30 characters: lowercase letters, digits and dashes, starting with a letter and not ending with a dash. `filter` uses the [Logging query language](https://cloud.google.com/logging/docs/view/logging-query-language).

## Environment variables

| Variable                              | Required | What it is                                                                 |
| ------------------------------------- | -------- | -------------------------------------------------------------------------- |
| `GOOGLE_APPLICATION_CREDENTIALS_JSON` | yes      | The whole JSON key of a service account. Give it read access to logs only. |

A mount can rename the variable with its second argument, as in [Extensions](../concepts/extensions.md#mounting).

## Hosts it reaches

| Host                     | Why                                        |
| ------------------------ | ------------------------------------------ |
| `logging.googleapis.com` | Reads log entries.                         |
| `oauth2.googleapis.com`  | Trades the signed key request for a token. |

## Limits

- It calls `entries:list` with the project, the filter, a time bound and a severity bound, oldest entries first.
- The first read starts 15 minutes back. Later reads continue from the last timestamp read, and skip entries already read at that timestamp.
- One read takes pages of at most 50 entries, at most 20 pages, and stays within the byte budget it is given.
- Each call to Google times out after 30 seconds, and is sent once. A redirect is a failure, never followed.
- The text of an entry comes from its text payload, the `message` of its JSON payload, or a summary of an audit log entry. Entries that do not parse are reported as a gap.
- Lines of one kind stay one incident while they keep coming within 60 minutes. Past `dailyCap` new incidents in a day, new kinds are dropped until the next day, and `edgard` logs how many it dropped.
- An incident's title reads like `Cloud Logging · nightly_sync: Container exited with code 1`, never with an id or a fingerprint. The full log lines are in the body, fenced.
- Each line says where it ran and on which build, when the entry carries it. The environment is the resource's Kubernetes namespace (`namespace_name`), or else its location (`location`, such as the region of a Cloud Run service). Use the same names your releases extension uses for its environments.
- The commit is the entry label `commit-sha`, or the pod label `k8s-pod/commit-sha` on GKE, only when it is a full 40-character commit id in lowercase hex. Without that label, and when `commitPattern` is set, the commit is what its capture group finds in the first or last 4 KB of the entry's text, only when that is 7 to 40 hex digits; it is kept in lowercase. Anything else is left out, never guessed. `edgard` refuses a `commitPattern` that does not compile, does not have exactly one capture group, or could take time that grows faster than the text: one with a backreference, a repeated group that holds a repeat or an `|`, more than one open-ended repeat (`*`, `+`, `{n,}`, or a repeat of more than 64), or repeats that together split a text more than 8192 ways, an open-ended repeat counting as 64, so `git: ([0-9a-f]{7,40})` and `commit[=:] *([0-9a-f]{7,40})` pass and `a{1,64}a{1,64}a{1,64}(b)` does not.
- Each incident carries the environment and the commit of its newest line. A full commit id lets EDGAR tell whether a fix reached the build that wrote it. A full or short one lets a shared mount route the incident to the project whose repository holds that commit.

### Routing to projects

Each incident is labelled `svc:<project>` with the project `services` gives the service that wrote it, or with the service's own name, and `default:<project>` when `defaultProject` is set. The engine routes a shared mount's items by these labels, so several projects can share one mount through [`[routing]`](../reference/configuration.md#routing): add the feeder to each project whose services write to it. The service is the resource's `service_name`, `module_id`, `function_name`, `container_name` or `job_name` label, in that order, else the resource type.

A virtual machine's entries carry none of those labels, so their service is the resource type, such as `gce_instance`, which names no project. When your programs write their build commit into each line, such as `git: 3f2a9c1`, set `commitPattern` to find it. The engine then asks the forge of each project's repositories which one holds that commit, and routes the incident there, before a project name in the text and before `defaultProject`.

```ts
googleCloudLogging({
  projectId: 'acme-production',
  services: { 'checkout-worker': 'payments' },
  defaultProject: 'platform',
  commitPattern: 'git: ([0-9a-f]{7,40})',
});
```

### Tokens for other Google APIs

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

## Errors

| Code                                       | When                                                     | Fix                                                                    |
| ------------------------------------------ | -------------------------------------------------------- | ---------------------------------------------------------------------- |
| `error_google_logging_unauthenticated`     | Google refused the service account key.                  | Set a key that is not deleted or disabled.                             |
| `error_google_logging_denied`              | The service account may not read logs.                   | Give it `roles/logging.viewer` on the project.                         |
| `error_google_logging_rate_limited`        | Google rate limited a read.                              | Wait. Poll less often if it repeats.                                   |
| `error_google_logging_invalid`             | Google refused a read as invalid.                        | Check `filter` against the Logging query language.                     |
| `error_google_logging_not_found`           | Google found nothing for a read.                         | Check `projectId`.                                                     |
| `error_google_logging_unavailable`         | Google did not answer.                                   | Wait. Check the Google Cloud status page if it lasts.                  |
| `error_google_logging_fetch_refused`       | EDGAR refused to send a call to an undeclared host.      | Report it with the URL in the logged cause.                            |
| `error_google_logging_bad_answer`          | Google answered with a body EDGAR cannot read.           | Report it with the logged cause. The Google API may have changed.      |
| `error_google_logging_unexpected`          | Google answered with a status EDGAR cannot place.        | Report it with the logged cause, so the mapping table can learn it.    |
| `error_google_logging_credentials_invalid` | The variable is not a service account key EDGAR can use. | Paste the whole JSON key file, as Google Cloud downloads it.           |
| `error_google_logging_cursor_invalid`      | The saved log cursor cannot be read.                     | Reset the feed cursor. The next read starts from the last few minutes. |

Every code is in [Error codes](../reference/errors.md#google-cloud-logging-extension).

## Troubleshooting

- **`edgar doctor` refuses `projectId`.** Use the project id, not its name or number.
- **No incidents appear.** Check that entries reach `minSeverity`, and that `filter` matches them in the Cloud console's Logs Explorer.
- **It worked, then stopped with `error_google_logging_unauthenticated`.** The key was revoked or the account disabled. Make a new key.
- **Incidents stop late in the day.** The day's `dailyCap` was reached. Raise it, or fix the noisiest error first.
- **Incidents start read-only runs.** Set `trust = "team"` on the feeder, as [above](#let-incidents-open-pull-requests).
- **An agent says it cannot search the logs.** Check that its run's mode lists `google-cloud-logging__search` in `[modes]`, that its `AGENT.md` lists it under `tools`, and that its runtime can offer extension tools.
- **Incidents carry no environment or commit.** Add the `commit-sha` label to your log entries or pods, and check that the resource has a namespace or a location.
