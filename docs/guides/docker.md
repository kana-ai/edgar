# Docker logs

The `docker` extension reads the logs of containers on the EDGAR host. It gives two capabilities:

- **logs**, to read log lines as evidence;
- a **feeder** that turns error storms into incidents, as work items.

## The smallest example

```ts
import { docker } from '@edgar/extension-docker';

docker({ containers: { label: 'com.example.watch=true' }, minSeverity: 'error', dailyCap: 10 });
```

## Options

| Option        | Default                  | Meaning                                                                             |
| ------------- | ------------------------ | ----------------------------------------------------------------------------------- |
| `socket`      | `/run/edgar/docker.sock` | The absolute path of a **read-only Docker log proxy** socket.                       |
| `containers`  | every running container  | Either `{ names: [...] }` (1 to 20 container names) or `{ label: 'key=value' }`.    |
| `minSeverity` | `error`                  | The lowest severity that counts: `debug`, `info`, `warning`, `error` or `critical`. |
| `dailyCap`    | `10`                     | The most new incidents a day, 1 to 1000.                                            |

## Environment

None.

## What it needs

The extension talks HTTP to the Docker Engine API over a Unix socket. It only lists containers and reads their logs. Do not point it at Docker's own socket, which gives full control of the host. Run a proxy that allows only those read calls, and give EDGAR that proxy's socket.

## What it does

- One read covers at most 20 containers. It splits its byte and line budget evenly, so one loud container cannot hide the others. A container that went away is recorded as a gap, not a failure.
- The feeder groups lines by their message template, per service: times, ids, addresses, quoted text and numbers, with or without a minus sign, do not count. Lines of one kind stay one incident while they keep coming within 60 minutes. Each incident is one work item, and its log text is untrusted and fenced. An Admin sees each kind of error, how often and when it was seen and what EDGAR did, on the console's Errors page.
- An incident's title names the source, the job and what happened, such as `Docker · api: Connection refused`. The job is a `job=`, `entrypoint=`, `service=`, `task=` or `worker=` field of the line, or else the service. What happened is the line's first line without ids, `name=value` fields or text in parentheses. The full lines stay in the body.
- Each log line also carries the commit of its container's image, from the standard image label `org.opencontainers.image.revision`, when that label is a full 40-character commit id in lowercase hex. Docker names no environment, so lines carry none. Anything else is left out, never guessed. Each incident item carries the commit of its newest line as `seenCommit`, so EDGAR can tell whether a fix reached the build that wrote it.

## Let incidents open pull requests

An incident has no human author, so by default it starts a read-only run: EDGAR answers with a plan and changes no code. When the logs come from your own services, set `trust = "team"` on the feeder in the project file:

```toml
[[feeders]]
mount = "docker"
workflow = "card.to-pr"
trust = "team"
```

Its incidents then start team runs that may open a pull request. The log text stays fenced as untrusted, and a person still merges. `trust = "team"` never lifts an item a person wrote: `edgard` refuses to start with `error_feeder_trust_needs_logs` when the feeder's mount has no `logs` capability. See [Configuration](../reference/configuration.md#feeders).

## When something fails

| You see                      | What to do                                                           |
| ---------------------------- | -------------------------------------------------------------------- |
| `error_docker_unavailable`   | The proxy at the socket did not answer. Start it, or fix `socket`.   |
| `error_docker_socket_denied` | EDGAR's user may not open the socket. Fix its owner or mode.         |
| `error_docker_denied`        | The proxy refused a call. Allow listing containers and reading logs. |

Every code is in [Error codes](../reference/errors.md#docker-extension).
