# @edgar/extension-docker

Reads the logs of Docker containers on the same host. Edgar uses them in two ways:

- as evidence: an agent can read recent log lines while it works on a task;
- as incidents: serious lines become work items, one per kind of error.

## Why a read-only proxy

The Docker socket (`/var/run/docker.sock`) gives full control of the host. Anything that can write to it can start a privileged container. This extension never opens that socket. It talks to a small proxy socket, by default `/run/edgar/docker.sock`, that `edgar system install` will create.

The proxy must follow this contract:

- It allows only `GET` requests.
- It allows only these two paths, with any query string:
  - `/containers/json`
  - `/containers/{id}/logs`
- It answers `403` to every other method or path.

So even if a log line tricks an agent, the most anyone can do through this extension is read logs.

## Options

```ts
docker({
  socket: '/run/edgar/docker.sock',
  containers: { names: ['shop-api-1', 'shop-worker-1'] },
  minSeverity: 'error',
  dailyCap: 10,
});
```

- `socket`: the proxy socket path. Defaults to `/run/edgar/docker.sock`.
- `containers`: which running containers to read, either `{ names: [...] }` (exact names, up to 20) or `{ label: 'key=value' }`. Leave it out to read every running container.
- `minSeverity`: the lowest severity that becomes an incident: `debug`, `info`, `warning`, `error` or `critical`. Defaults to `error`.
- `dailyCap`: the most new incidents per day. Defaults to 10.

The extension reads no environment variables.

## How it reads

- It lists the matching containers with `GET /containers/json`, then reads each one with `GET /containers/{id}/logs?stdout=1&stderr=1&timestamps=1`.
- The first read takes the newest lines. Later reads continue from the last timestamp read for each container.
- It reads both the multiplexed stream and the raw stream of containers that use a TTY.
- Severity comes from a JSON `level` or `severity` field, a `level=...` field, words such as `ERROR`, `FATAL`, `panic:` or `Traceback`, and otherwise from the stream: stderr is a warning, stdout is info.
- One read takes at most the byte budget it is given, split evenly between containers, and covers at most 20 containers. Anything it skips for good, such as a container that went away, is reported as a gap.
- A line's commit is its image's `org.opencontainers.image.revision` label, only when it is a full 40-character lowercase hex commit id. Lines carry no environment, since Docker names none.

## Incidents

Repeated errors of one kind collapse into one incident: fifteen alerts make one work item. A kind of error stays one incident while it keeps coming back within an hour. Log text is always treated as untrusted data and is fenced before an agent sees it.
