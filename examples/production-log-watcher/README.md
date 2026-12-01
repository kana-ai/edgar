# Production log watcher

The `api` service runs in Docker on the EDGAR host. When it starts to throw the same error again and again, EDGAR opens one incident, finds the cause in the code and opens a draft pull request.

## What is in this folder

```text
production-log-watcher/
├── edgar.toml                # workspace and one admin
├── edgar.config.ts           # github, docker and claude-code
└── projects/api/edgar.toml   # the repository, its check and the docker feeder
```

## How it works

1. **A read-only log proxy.** Docker's own socket gives full control of the host, so EDGAR never uses it. You run a small proxy that allows only listing containers and reading their logs, on `/run/edgar/docker.sock`.
2. **The Docker extension reads logs.** `edgar.config.ts` mounts it:

   ```ts
   import { docker } from '@edgar/extension-docker';

   docker({ containers: { label: 'com.example.watch=true' }, minSeverity: 'error', dailyCap: 10 });
   ```

3. **Error storms become incidents.** The feeder groups error lines by their message template and service. Lines of one kind stay one incident while they keep coming within 60 minutes. At most 10 new incidents a day reach EDGAR.
4. **The incident starts a run.** The project file names the feeder:

   ```toml
   [[feeders]]
   mount = "docker"
   workflow = "card.to-pr"
   trust = "team"
   ```

   `trust = "team"` says the incidents come from your own services, so each one starts a team run that may open a draft pull request. Without it, an incident has no human author and starts a read-only run: EDGAR answers with a plan and changes no code. The log text stays untrusted and fenced either way, and a person still merges. `edgard` refuses to start with `error_feeder_trust_needs_logs` if the feeder's mount reads no logs and writes no machine findings, so the setting never lifts an item a person wrote.

5. **Evidence for agents.** The same mount's `logs` capability lets EDGAR read the lines around an error.

`google-cloud-logging` works the same way for a Google Cloud project. See its [guide](../../docs/guides/google-cloud-logging.md).

## Read more

- [Docker logs](../../docs/guides/docker.md)
- [Security model](../../docs/concepts/security-model.md)
