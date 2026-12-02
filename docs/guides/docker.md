# Docker logs

The `docker` extension reads the logs of containers on the EDGAR host. It fills two slots: `logs`, to read log lines as evidence, and a `feeder` that turns error storms into incidents, as work items.

## What it does

- An agent can read recent log lines of your containers while it works on a task.
- Serious lines become incidents. Lines of one kind collapse into one incident: fifteen alerts make one work item.
- An Admin sees each kind of error, how often and when it was seen and what EDGAR did, on the console's Errors page.
- Log text is always untrusted. It is fenced before an agent sees it, so it never becomes an instruction.

## Before you start

You need:

- Docker Engine on the EDGAR host.
- A read-only Docker log proxy that listens on a Unix socket EDGAR's user may open. See [The proxy contract](#the-proxy-contract).

The Docker socket (`/var/run/docker.sock`) gives full control of the host. Anything that can write to it can start a privileged container. This extension never opens that socket. It talks only to the proxy's socket, by default `/run/edgar/docker.sock`.

The extension speaks the [Docker Engine API](https://docs.docker.com/reference/api/engine/) through the proxy. It needs no token.

### The proxy contract

The proxy must follow this contract:

- It allows only `GET` requests.
- It allows only these two paths, with any query string:
  - `/containers/json`
  - `/containers/{id}/logs`
- It answers `403` to every other method or path.

So even if a log line tricks an agent, the most anyone can do through this extension is read logs.

## Set it up

1. Run a proxy that follows [the contract](#the-proxy-contract), and give EDGAR's user the right to open its socket.
2. Mount the extension in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { docker } from '@edgar/extension-docker';

   export default defineConfig({
     extensions: [
       docker({
         containers: { label: 'com.example.watch=true' },
         minSeverity: 'error',
         dailyCap: 10,
       }),
     ],
   });
   ```

3. To turn incidents into work items, add a feeder to the project file, `projects/<name>/edgar.toml`:

   ```toml
   [[feeders]]
   mount = "docker"
   workflow = "card.to-pr"
   ```

4. Run `edgar doctor <workspace>` to check the options and the mount.

### Let incidents open pull requests

An incident has no human author, so by default it starts a read-only run: EDGAR answers with a plan and changes no code. When the logs come from your own services, set `trust = "team"` on the feeder:

```toml
[[feeders]]
mount = "docker"
workflow = "card.to-pr"
trust = "team"
```

Its incidents then start team runs that may open a pull request. The log text stays fenced as untrusted, and a person still merges. `trust = "team"` never lifts an item a person wrote. `edgard` refuses to start with `error_feeder_trust_needs_logs` when the feeder's mount has no `logs` capability and its feeder is not machine-written. The Docker feeder is machine-written, so `trust = "team"` is accepted. See [Configuration](../reference/configuration.md#feeders).

## Options

| Option        | Type   | Default                  | Allowed values                                  | What it does                                  |
| ------------- | ------ | ------------------------ | ----------------------------------------------- | --------------------------------------------- |
| `socket`      | string | `/run/edgar/docker.sock` | An absolute path, at most 200 characters        | The socket of the read-only Docker log proxy. |
| `containers`  | object | every running container  | `{ names: [...] }` or `{ label: 'key=value' }`  | Which running containers to read.             |
| `minSeverity` | string | `error`                  | `debug`, `info`, `warning`, `error`, `critical` | The lowest severity that becomes an incident. |
| `dailyCap`    | number | `10`                     | A whole number from 1 to 1000                   | The most new incidents a day.                 |

`containers.names` holds 1 to 20 exact container names, each at most 128 characters. `containers.label` is one `key=value` label, at most 200 characters.

## Environment variables

None. The extension reads no environment variables.

## Hosts it reaches

None. The extension reaches no host on the network. It talks HTTP to the proxy over the Unix socket in `socket`.

## Limits

- It lists the matching containers with `GET /containers/json`, then reads each one with `GET /containers/{id}/logs`, with both streams and timestamps.
- The first read takes the newest lines. Later reads continue from the last timestamp read for each container.
- It reads both the multiplexed stream and the raw stream of containers that use a TTY.
- One read covers at most 20 containers. A read past that records the rest as a gap.
- One read takes at most the byte and line budget it is given, split evenly between containers, so one loud container cannot hide the others.
- Anything it skips for good, such as a container that went away, is recorded as a gap, not a failure.
- Each call to the proxy times out after 15 seconds.
- Severity comes from a JSON `level` or `severity` field, a `level=...` field, or words such as `ERROR`, `FATAL`, `panic:` or `Traceback`. Otherwise it comes from the stream: stderr is a warning, stdout is info.
- The feeder groups lines by their message template, per service. Times, ids, addresses, quoted text and numbers of any length, with or without a minus sign, do not count, so an id of 9 digits and one of 2 make one template.
- Lines of one kind stay one incident while they keep coming within 60 minutes.
- Past `dailyCap` new incidents in a day, new kinds are dropped until the next day, and `edgard` logs how many it dropped.
- An incident's title names the source, the job and what happened, such as `Docker · api: Connection refused`. The job is a `job=`, `entrypoint=`, `service=`, `task=` or `worker=` field of the line, or else the service. What happened is the line's first line without ids, `name=value` fields or text in parentheses. The full lines stay in the body.
- Each line carries the commit of its container's image, from the standard image label `org.opencontainers.image.revision`, only when that label is a full 40-character commit id in lowercase hex. Anything else is left out, never guessed. Each incident carries the commit of its newest line, so EDGAR can tell whether a fix reached the build that wrote it.
- Docker names no environment, so lines carry none.

## Errors

| Code                          | When                                              | Fix                                                                      |
| ----------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------ |
| `error_docker_unavailable`    | The proxy at the socket did not answer.           | Start the proxy, or fix `socket`.                                        |
| `error_docker_socket_denied`  | EDGAR's user may not open the socket.             | Fix the socket's owner or mode.                                          |
| `error_docker_denied`         | The proxy refused a call.                         | Allow `GET` on `/containers/json` and `/containers/{id}/logs`.           |
| `error_docker_invalid`        | Docker refused a call as invalid.                 | Check the `containers` option.                                           |
| `error_docker_bad_answer`     | Docker answered with a body EDGAR cannot read.    | Report it with the logged cause. The Docker Engine API may have changed. |
| `error_docker_unexpected`     | Docker answered with a status EDGAR cannot place. | Report it with the logged cause, so the mapping table can learn it.      |
| `error_docker_cursor_invalid` | The saved log cursor cannot be read.              | Reset the feed cursor. The next read starts from the newest lines.       |

Every code is in [Error codes](../reference/errors.md#docker-extension).

## Troubleshooting

- **No incidents appear.** Check that the feeder's project names `mount = "docker"`, and that lines reach `minSeverity`. A line with no level on stdout counts as info, below the default `error`.
- **One container is missing.** Check its name or label against `containers`. Only running containers are read.
- **Incidents stop late in the day.** The day's `dailyCap` was reached. Raise it, or fix the noisiest error first.
- **Incidents start read-only runs.** Set `trust = "team"` on the feeder, as [above](#let-incidents-open-pull-requests).
- **Incidents carry no commit.** Set the image label `org.opencontainers.image.revision` to the full commit id when you build the image.
