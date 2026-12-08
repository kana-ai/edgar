# Self-hosting

This page runs EDGAR on one Linux machine for a team. It uses a generic virtual machine behind an identity-aware proxy, such as Google Cloud's IAP, and two systemd services. The [self-hosting-vm example](../../examples/self-hosting-vm/README.md) holds a matching workspace.

There is no installer yet. Each step below is done by hand.

## What runs where

| Part                                   | What it does                                                                | Runs as                             |
| -------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------- |
| `edgard serve`                         | The HTTP API, `/mcp`, `/health` and `/pub/`.                                | the service user                    |
| `edgard work`                          | The engine: migrations, feeders, steps, the model proxy and agent sessions. | the service user                    |
| Postgres with `pg_search` and `vector` | All state.                                                                  | its own container or server         |
| `edgar-session-run`                    | Starts each agent session as a locked-down systemd unit.                    | root, through `sudo`                |
| `edgar-stack-run`                      | Optional. Starts, checks and stops a run's dev stack with Docker Compose.   | `edgar-stack`, through `sudo`       |
| Agent pool users                       | One per session at a time.                                                  | `edgar-agent1`, `edgar-agent2`, ... |
| The web console (`apps/web`)           | Optional. A Next.js app that calls the API.                                 | the service user                    |

## 1. The machine

- A recent Linux with systemd and cgroup v2, `sudo`, `setfacl` and `flock`.
- Bun 1.4.5 and Git, or a [release](../get-started/install.md#from-a-release), whose binaries need no Bun.
- Node.js 24.11 or later, below 25, if you run the web console.
- Docker, if you run the database from `compose.yaml`.
- The coding-agent command line your agents use (`claude` or `codex`), in a folder on `EDGAR_SESSION_PATH` (by default `/usr/local/bin:/usr/bin:/bin`).

Make a service user, here `edgar`, with a home folder. Clone EDGAR into a folder it owns, and run `bun install --frozen-lockfile`. From a release, unpack it instead, and use `bin/edgard serve` and `bin/edgard work` as the units' `ExecStart`, and the files in its `host/` folder where this page names `packages/runtime/host/`. A release finds `edgar` beside `edgard`, so it needs no `EDGAR_CLI`.

## 2. The database

Start the bundled database with a strong password:

```bash
EDGAR_DATABASE_PASSWORD='<a long random password>' docker compose up -d database
```

It listens on `127.0.0.1:54329` only. Back up its volume. `pg_search` is licensed AGPL v3; see [Install](../get-started/install.md).

## 3. The workspace

Make the workspace with `edgar init`, or copy an example. Write `.env` next to `edgar.toml`, owned by `edgar`, mode 600. It holds both database URLs and every token. See [Environment](../reference/environment.md).

You do not set the application role's password in Postgres. On start, the engine (`edgard work`, or `edgard all`) migrates the database as the owner, then gives `edgar_application` its login with the password in `EDGAR_APPLICATION_DATABASE_URL`.

Check it:

```bash
bun run edgar doctor /home/edgar/workspace
```

## 4. Agent sessions

Skip this section if you only run workflows with no agent steps.

1. **Install the launcher, the slice and the sudo rule** from `packages/runtime/host/`:

   ```bash
   sudo install -m 755 -o root -g root packages/runtime/host/edgar-session-run /usr/local/sbin/edgar-session-run
   sudo install -m 644 -o root -g root packages/runtime/host/edgar-sessions.slice /etc/systemd/system/edgar-sessions.slice
   sudo install -m 440 -o root -g root packages/runtime/host/sudoers /etc/sudoers.d/edgar-sessions
   sudo visudo -c
   sudo systemctl daemon-reload
   ```

   The sudo rule names the user `edgar`. Change it if your service user has another name.

2. **Make the agent pool users.** Each session runs as a free one, so two sessions never share a user. Make as many as `[workers]` slots in total, for example:

   ```bash
   sudo groupadd --system edgar-agents
   for n in 1 2 3 4; do sudo useradd --system --no-create-home --shell /usr/sbin/nologin --groups edgar-agents "edgar-agent$n"; done
   ```

3. **Make the folders**, owned by `edgar`:

   ```bash
   sudo install -d -m 700 -o edgar -g edgar /var/lib/edgar/sessions /var/lib/edgar/mirrors /var/lib/edgar/runs /var/lib/edgar/guard
   sudo install -d -m 755 -o edgar -g edgar /var/lib/edgar/slots /var/lib/edgar/cache
   sudo setfacl -m g:edgar-agents:x /var/lib/edgar/guard
   ```

   The guard folder stays closed to listing, but the agent users must be able to pass through it to reach their session's guard socket. Without the `setfacl` line, every tool call of a session fails with "the guard is unreachable".

   `/var/lib/edgar/cache` is `EDGAR_CACHE_ROOT`. Leave it out if you do not set that variable.

4. **Write `/etc/edgar-sessions.conf`**, owned by root, mode 644:

   ```text
   SLOT_ROOT=/var/lib/edgar/slots
   SESSION_ROOT=/var/lib/edgar/sessions
   MEMORY_MAX_BYTES_CAP=6442450944
   TASKS_MAX_CAP=1024
   RUNTIME_MAX_SECONDS_CAP=14400
   AGENT_POOL_SIZE=4
   AGENT_USER_PREFIX=edgar-agent
   CACHE_ROOT=/var/lib/edgar/cache
   ```

   | Key                                                                | Meaning                                                                                                                                                                                                                                                |
   | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
   | `SLOT_ROOT`                                                        | Where run checkouts live. Must equal `EDGAR_SLOTS_ROOT`.                                                                                                                                                                                               |
   | `SESSION_ROOT`                                                     | Where `edgard` writes each session's environment file. Must equal `EDGAR_SESSION_ROOT`.                                                                                                                                                                |
   | `MEMORY_MAX_BYTES_CAP`, `TASKS_MAX_CAP`, `RUNTIME_MAX_SECONDS_CAP` | The highest limits a session may ask for. The launcher refuses anything above.                                                                                                                                                                         |
   | `AGENT_POOL_SIZE`                                                  | How many pool users exist.                                                                                                                                                                                                                             |
   | `AGENT_USER_PREFIX`                                                | Their names without the number.                                                                                                                                                                                                                        |
   | `CACHE_ROOT`                                                       | Optional. Must equal `EDGAR_CACHE_ROOT`. Only a folder `<CACHE_ROOT>/projects/<project>` that is its own real path, with no link on the way, can be the extra writable folder of a `[[setup]]` step. Without it the launcher refuses every setup step. |

5. **Give `edgard work` the session variables.** All six, or none. They go in the unit below.

### Keep agent sessions off local services

A session unit reaches only loopback (`IPAddressAllow=localhost`), but on loopback it reaches every port: the API, the web console, the database, a proxy's admin endpoint and any container port published on `127.0.0.1`. A session runs code an agent wrote, so let the agent users reach only what a session needs: DNS, the worker's model proxy and its registry tunnel. Pin those two ports with `EDGAR_PROXY_PORT` and `EDGAR_REGISTRY_TUNNEL_PORT` in `edgar-work.service`, give each worker its own two, and reject everything else the agent users send on `lo`. Keep the rule in its own file and unit, as for the stack user below, never in `/etc/nftables.conf`. The file replaces the table in one step, so loading it again is safe:

```bash
uids=$(for n in 1 2 3 4; do id -u "edgar-agent$n"; done | paste -sd, -)
sudo tee /etc/edgar-agents.nft >/dev/null <<EOF
table inet edgar_agents {}
delete table inet edgar_agents
table inet edgar_agents {
  chain output {
    type filter hook output priority 0; policy accept;
    oifname "lo" meta skuid { $uids } udp dport 53 accept
    oifname "lo" meta skuid { $uids } tcp dport { 53, 4201, 4301 } accept
    oifname "lo" meta skuid { $uids } counter reject
  }
}
EOF
sudo tee /etc/systemd/system/edgar-agents-nft.service >/dev/null <<'EOF'
[Unit]
Description=Keep EDGAR agent sessions off local services

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/edgar-agents.nft
ExecReload=/usr/sbin/nft -f /etc/edgar-agents.nft
ExecStop=/usr/sbin/nft delete table inet edgar_agents

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now edgar-agents-nft.service
```

Then add to the `[Unit]` section of `edgar-work.service` `Requires=edgar-agents-nft.service` and `After=edgar-agents-nft.service`, so no worker starts without the rule, and to its `[Service]` section `Environment=EDGAR_PROXY_PORT=4201` and `Environment=EDGAR_REGISTRY_TUNNEL_PORT=4301`. Each session stops whenever the worker that started it stops or restarts, so no session is left to listen on a worker's port while it is down; this needs systemd 249 or later, and 254 or later is recommended (see [sessions and sandbox](../concepts/sessions-and-sandbox.md)). Change the uids when you add pool users, and add a project's stack ports to the accept line if its sessions use the stack. Check it as a pool user: the API is refused and the counter in `sudo nft list table inet edgar_agents` goes up.

```console
$ sudo -u edgar-agent1 curl -sS http://127.0.0.1:4100/health
curl: (7) Failed to connect to 127.0.0.1 port 4100 after 0 ms: Couldn't connect to server
```

### Dev stacks

Skip this section unless a project has [`[stack]`](../reference/configuration.md#stack). Stacks run on rootless Docker under a dedicated stack user, `edgar-stack`, never on a rootful Docker daemon and never as root. The helper refuses to run as root, and the sudo rule lets the service user run it only as the stack user.

1. **Make the stack user and give it rootless Docker.** Docker rootless needs `uidmap`, a range of sub-uids and sub-gids, and lingering, so the user's daemon runs without a login. Install `uidmap`, `slirp4netns` and Docker's `docker-ce-rootless-extras` package. With your distribution's Docker package instead, unpack Docker's static `docker-rootless-extras` archive of the same version into the folder that holds `docker` and `dockerd`, usually `/usr/bin`: the setup tool runs `docker` from its own folder, and when it cannot, it never enables the daemon, which then does not start again after a reboot. Then:

   ```bash
   sudo useradd --create-home --shell /usr/sbin/nologin edgar-stack
   grep -q '^edgar-stack:' /etc/subuid || sudo usermod --add-subuids 300000-365535 edgar-stack
   grep -q '^edgar-stack:' /etc/subgid || sudo usermod --add-subgids 300000-365535 edgar-stack
   sudo loginctl enable-linger edgar-stack
   uid=$(id -u edgar-stack)
   sudo -u edgar-stack XDG_RUNTIME_DIR=/run/user/$uid DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$uid/bus \
     dockerd-rootless-setuptool.sh install --skip-iptables
   ```

   The daemon listens on `/run/user/<uid>/docker.sock`, owned by the stack user. The helper sets `DOCKER_HOST` to that socket itself and never reads it from anywhere else. A port a stack publishes on `127.0.0.1` is opened on the host's loopback by rootlesskit, so checks and sessions reach it there. The stack user must be able to read the workspace's project folders and the runs' checkouts. Membership of the service user's group is enough for the project folders, which only the helper reads on the host. It is not enough for the checkouts: a stack's containers mount the run's checkout, and rootless Docker keeps only the stack user's own uid inside a container and drops its groups, so the app would see its own files as permission denied and never turn healthy. Give the stack user itself a default ACL entry on `SLOT_ROOT`, so each new run's checkout is readable to it:

   ```bash
   sudo setfacl -d -m u:edgar-stack:rX /var/lib/edgar/slots
   ```

2. **Install the stack helper** next to the launcher. The sudo rule installed above already allows it, as `edgar-stack` only:

   ```bash
   sudo install -m 755 -o root -g root packages/runtime/host/edgar-stack-run /usr/local/sbin/edgar-stack-run
   ```

3. **Add three keys to `/etc/edgar-sessions.conf`**:

   ```text
   WORKSPACE_ROOT=/home/edgar/workspace
   STACK_POOL_SIZE=4
   STACK_USER=edgar-stack
   ```

   | Key               | Meaning                                                                                            |
   | ----------------- | -------------------------------------------------------------------------------------------------- |
   | `WORKSPACE_ROOT`  | The workspace folder, its own real path. The helper reads `projects/<project>/compose.yaml` there. |
   | `STACK_POOL_SIZE` | The highest slot number any project's `[stack]` pool may use. The helper refuses a slot above it.  |
   | `STACK_USER`      | The stack user. The helper refuses to run as anyone else.                                          |

   `edgar doctor` checks, when a project sets `[stack]`, that the helper can be run and that the file sets all three keys.

4. **Keep stack containers away from the cloud metadata address.** A stack runs code from the run's checkout, which an agent wrote, and can reach the internet. Session and check units reach only loopback (`IPAddressDeny=any`), but a container is not a unit. On a cloud VM, the metadata address `169.254.169.254` hands out a token for the VM's service account. Rootless Docker does not use the `DOCKER-USER` chain: a container's outbound connections are opened on the host by the stack user's network process (slirp4netns or pasta), so an nftables rule on the stack user's uid drops them, whichever of the two the daemon uses. On some clouds, Google Compute Engine among them, the same address is also the VM's DNS resolver, so the rule lets DNS through before it drops the rest. Keep the rule in its own file and load it with its own unit before the stack user's session starts. Do not add it to `/etc/nftables.conf`: on Ubuntu that file starts with `flush ruleset`, which would remove Docker's rules once `nftables.service` runs.

   ```bash
   sudo tee /etc/edgar-stack.nft >/dev/null <<'EOF'
   table inet edgar_stack {
     chain output {
       type filter hook output priority 0; policy accept;
       meta skuid "edgar-stack" ip daddr 169.254.169.254 udp dport 53 accept
       meta skuid "edgar-stack" ip daddr 169.254.169.254 tcp dport 53 accept
       meta skuid "edgar-stack" ip daddr 169.254.169.254 counter drop
     }
   }
   EOF
   uid=$(id -u edgar-stack)
   sudo tee /etc/systemd/system/edgar-stack-nft.service >/dev/null <<EOF
   [Unit]
   Description=Keep EDGAR's stack user away from the cloud metadata address
   Before=user@$uid.service

   [Service]
   Type=oneshot
   RemainAfterExit=yes
   ExecStart=/bin/sh -c 'nft delete table inet edgar_stack 2>/dev/null; nft -f /etc/edgar-stack.nft'
   ExecStop=/usr/sbin/nft delete table inet edgar_stack

   [Install]
   WantedBy=multi-user.target
   EOF
   sudo systemctl daemon-reload
   sudo systemctl enable --now edgar-stack-nft.service
   ```

   Check it from a container of a stack: a request to `http://169.254.169.254/` times out, the rule's drop counter (`sudo nft list table inet edgar_stack`) goes up, and DNS still resolves. The rule also stops the stack user's own processes from reaching the address, which none of them needs.

5. **For screenshots, make the capture folder and build the browser.** Skip this step unless a project lists `[[stack.screenshots]]`. The helper writes each run's screenshots to `/var/lib/edgar-captures/<run id>/`, which the stack user owns and the service user's group reads. The browser is a headless Chromium on a supported Alpine pinned by digest, built once on the stack user's rootless Docker:

   ```bash
   sudo install -d -m 2750 -o edgar-stack -g edgar /var/lib/edgar-captures
   uid=$(id -u edgar-stack)
   sudo -u edgar-stack DOCKER_HOST=unix:///run/user/$uid/docker.sock \
     docker build -t edgar-capture:1 - < packages/runtime/host/edgar-capture.Dockerfile
   ```

   The helper refuses to capture when the folder has any other owner or mode, and exits 78 while `edgar-capture:1` is missing; it never pulls a browser. Build the image again to take Chromium's security fixes. The browser shares the network of the stack user's Docker, where the stack's loopback ports are open, and the nftables rule above applies to it too.

The helper takes only a verb (`up`, `health`, `down` or `capture`), a project name, a slot number and a run id, and builds every `docker` call itself. `capture` also takes a screenshot name, a port and a path, opens only `http://127.0.0.1:<port><path>`, and only for a port a container of the run's stack publishes on 127.0.0.1; the browser refuses every other host. `down` also removes the run's screenshots. The compose file is always the project folder's `compose.yaml`, and the compose project is always `edgar-<project>-<slot>`. `edgard` hands it the stack's variables on stdin, so no file is shared between the two users; the helper keeps them in a folder of its own under the stack user's runtime folder, at mode 600, and refuses any line that is not `NAME='value'`. Calls on one slot run one at a time. `edgard` kills a call still running after 10 minutes (`error_stack_helper_timed_out`), so a stuck `up` or `health` fails the run's verify instead of holding it, and a stuck `down` still frees the slot. It kills the `sudo` it started; a helper stuck inside `docker compose` can keep running, and keep its slot's lock, until you stop it. Agent sessions and checks never get Docker, and cannot call the helper: `NoNewPrivileges` stops `sudo` in their units.

EDGAR gives a stack only to a run the team started (a card written by a team member, or a feeder that counts the author as the team's). A run an outside author started gets `error_stack_untrusted` and no stack. After `up`, the helper checks that every published port is bound to `127.0.0.1` and that no container uses the host's network; otherwise it takes the stack down again (`error_stack_ports_public`). Publish each port in `compose.yaml` as `"127.0.0.1:${PORT}:<container port>"`.

Whoever can change `compose.yaml` can run any container as the stack user, with that user's files and network, so keep the workspace's project folders writable only by people you trust with the host.

### Tools, Go modules and native libraries

Nobody installs anything on the host per project. With `EDGAR_CACHE_ROOT` set, each new checkout is readied before agents start in it:

1. **Tools.** `edgard` reads what the repository pins: `mise.toml`, `.tool-versions`, the `go` and `toolchain` lines of each `go.mod`, `.nvmrc` or `.node-version`, the node engine and `packageManager` of `package.json`, `rust-toolchain` or `rust-toolchain.toml`, and `.python-version`. It also reads the project's `[[checks]]` and `[[setup]]` commands, word by word, without running them, and takes the program each simple command starts, such as `actionlint` in `actionlint -color`. Every pinned tool, and every such program that is not on `EDGAR_SESSION_PATH` or in the checkout's `node_modules/.bin`, is installed with [mise](https://mise.jdx.dev): at the pinned version, or at the latest one for a program a command names. A program installs under its own name, so a check that runs `actionlint` gets the `actionlint` tool; `gofmt`, `npm`, `npx`, `pip`, `cargo` and a few others come with `go`, `node`, `python` and `rust`. mise installs only from the aqua registry, whose downloads it checks against the registry's checksums, and its own core tools such as `go`, `node` and `python`; every backend that would run a package manager or a plugin's scripts on the host is off, and mise reads no configuration file of the host or the repository. Each version is installed once per host, into `<EDGAR_CACHE_ROOT>/mise`, and its programs are linked first on the checkout's `PATH`. `edgard` downloads the mise release it pins into the same folder the first time it needs it, and checks its SHA-256 before it runs it. What was installed, with the version asked for, the version picked and what asked for it, is written to `toolchains.json` in the run's folder, and a tool that could not be installed is listed there with `error_toolchain_not_installed` or `error_toolchain_installer_unavailable` and how to fix it. The run goes on; the check that needs the tool then fails and says what is missing.
2. **Go modules.** `edgard` runs `go mod download all` with the installed Go for every Go module in the checkout, into `<EDGAR_CACHE_ROOT>/go/mod`, which fetches every module the build list selects. Go also reads the go.mod of other versions in the module graph without their zip; `edgard` then reads each module's graph with `go mod graph` and fetches the zip of every version in it that the cache holds only the go.mod of, so the checkout's graph never leaves a go.mod alone in the cache, which a session could not complete on a cache it may not write. A module a workspace mirror stands in for is left out, and versions are fetched 100 to a command, and a version whose zip cannot be fetched is logged as `go module zips not fetched` and tried again a day later. Only a module a mirror stands in for may be read with git (`GOVCS=private:git,public:off`); every other one comes from the Go proxy. The first checkout of a large repository fetches more; later ones fetch only what is new. A fetch still running after 10 minutes is killed and logged as `go modules not fetched`, and the run goes on. Checks then read only that cache. A session's go reads it too, and asks the Go module server on the model proxy, `/modules/<module token>/go`, under a token of the session's own that only the module server takes, for an exact version it lacks, such as the one a dependency upgrade needs: `edgard` runs `go mod download <module>@<version>` with the newest installed Go into the same cache, through the Go proxy and its checksum database, and logs `go module fetched` or `go module not fetched`. See [the model proxy](../concepts/sessions-and-sandbox.md#the-model-proxy) for its limits. `edgard` writes the checkout's private modules, those a workspace mirror stands in for, to `.git/edgar-go-private`, and each session gets them in `GOPRIVATE`, `GONOPROXY` and `GONOSUMDB`. The server listens on the model proxy's port, so the rule that [keeps agent sessions off local services](#keep-agent-sessions-off-local-services) needs no new port. A private module cannot come from the Go proxy, so EDGAR fetches it from the workspace's own mirror when it can: a workspace mirror stands in for the module path its own go.mod declares, read from the mirror's default branch, and for every path under it. A required module whose path is, or sits under, the module path of exactly one repository of the workspace's projects is fetched from that repository's mirror on the host, with no token and no network: `github.com/acme/billing-go` comes from the mirror of `https://github.com/acme/billing-go`, and also from the mirror of `https://github.com/octo/billing-go` when that repository's go.mod still declares `module github.com/acme/billing-go` from a former owner. A mirror with no readable go.mod, such as one no run has cloned yet, stands in for its URL's host, owner and name only; the module server reads the mirrors' go.mod files again every 10 minutes, or every 30 seconds while git cannot read one, such as before its first clone; a repository with no go.mod waits the 10 minutes. Two mirrors that declare the same module path are logged as `workspace mirrors declare the same go module`, and that module comes from neither. A public module that only shares a repository's name, such as `github.com/pkg/errors` beside a workspace repository named `errors`, still comes from the Go proxy. Other modules come from the Go proxy as before. Only a well-formed module path counts: a go.mod line that holds a comma, a pattern character or a space is ignored. EDGAR fetches that mirror first, and clones it when no run has used its repository yet.
3. **Setup steps.** Then each `[[setup]]` step of the project runs in a session unit, with `EDGAR_PROJECT_CACHE`, `<EDGAR_CACHE_ROOT>/projects/<project>`, writable, and the checkout read-only unless the step sets `writes = "checkout"`. The first step that fails stops the setup, and the run ends with `error_setup_failed` before any agent session starts. Cargo, pip, npm and Yarn reach their registries through the registry tunnel. See [Configuration](../reference/configuration.md#setup).

The host needs the compilers the setup steps call, such as `cargo` and a C compiler, on `EDGAR_SESSION_PATH`, once for all projects.

For example, a Go project whose root module requires `github.com/acme/go-lancedb`, a private Go binding to a Rust library. The workspace has a project for that repository, so its mirror is on the host. The binding links the library through its cgo directives:

```go
#cgo LDFLAGS: -L${SRCDIR}/../target/release -Wl,-rpath,${SRCDIR}/../target/release -lgo_lancedb
#cgo CFLAGS: -I${SRCDIR}/../
```

In the module cache that `target/release` folder never exists: the cache is read-only, and the build script writes a header into the crate's own folder. So a setup step copies the module's source into the project's cache and builds the library there, once per commit of the module, and the check points the linker and the loader at it:

```toml
[[setup]]
name = "lancedb"
run = '''
set -eu
c=$EDGAR_PROJECT_CACHE/lancedb
dir=$(go list -m -f '{{.Dir}}' github.com/acme/go-lancedb)
out=$c/${dir##*-}
mkdir -p $c; exec 9>$c/.lock; flock 9
[ -f $out/libgo_lancedb.so ] && exit 0
rm -rf $c/src; cp -R $dir $c/src; chmod -R u+w $c/src; cd $c/src
CARGO_HOME=$EDGAR_PROJECT_CACHE/cargo CARGO_TARGET_DIR=$c/target cargo build --release --locked
mkdir -p $out; cp $c/target/release/libgo_lancedb.so $out/
'''

[[checks]]
name = "go-tests"
run = '''
d=$EDGAR_PROJECT_CACHE/lancedb/$(go list -m -f '{{.Dir}}' github.com/acme/go-lancedb | sed 's/.*-//')
CGO_ENABLED=1 CGO_LDFLAGS="-L$d -Wl,-rpath,$d" LD_LIBRARY_PATH=$d go test ./...
'''
```

`go list -m` runs from the root module and prints the module's folder in the module cache, which ends in the pseudo-version's 12-character commit. The library goes to `$EDGAR_PROJECT_CACHE/lancedb/<commit>/libgo_lancedb.so`, so a new commit builds once and every later checkout skips the build. `flock` keeps two checkouts of the project from building at once. `CARGO_HOME` in the cache keeps the crates between builds. The `-L` the check adds is where the linker finds the library, and the `-rpath` or `LD_LIBRARY_PATH` is where the test binary loads it from. The header comes from the module cache, where it is checked in.

## 5. systemd units

`/etc/systemd/system/edgar-serve.service`:

```ini
[Unit]
Description=EDGAR API
After=network-online.target docker.service
Wants=network-online.target

[Service]
User=edgar
WorkingDirectory=/home/edgar/edgar
Environment=EDGAR_WORKSPACE=/home/edgar/workspace
Environment=EDGAR_HOST=127.0.0.1
Environment=EDGAR_PORT=4100
Environment=EDGAR_RELEASE=2026.11.0
ExecStart=/usr/local/bin/bun apps/edgard/src/main.ts serve
Restart=on-failure
KillMode=mixed
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
```

`/etc/systemd/system/edgar-work.service`:

```ini
[Unit]
Description=EDGAR worker
After=network-online.target docker.service
Wants=network-online.target

[Service]
User=edgar
WorkingDirectory=/home/edgar/edgar
Environment=EDGAR_WORKSPACE=/home/edgar/workspace
Environment=EDGAR_RELEASE=2026.11.0
Environment=EDGAR_SESSION_ROOT=/var/lib/edgar/sessions
Environment=EDGAR_SLOTS_ROOT=/var/lib/edgar/slots
Environment=EDGAR_MIRRORS_ROOT=/var/lib/edgar/mirrors
Environment=EDGAR_RUNS_ROOT=/var/lib/edgar/runs
Environment=EDGAR_GUARD_ROOT=/var/lib/edgar/guard
Environment=EDGAR_CACHE_ROOT=/var/lib/edgar/cache
Environment="EDGAR_CLI=/usr/local/bin/bun /home/edgar/edgar/apps/cli/src/main.ts"
ExecStart=/usr/local/bin/bun apps/edgard/src/main.ts work
Restart=on-failure
KillMode=mixed
TimeoutStopSec=30
WatchdogSec=10min
NotifyAccess=all
StateDirectory=edgar-work
EnvironmentFile=-/var/lib/edgar-work/last-stop
ExecStopPost=/bin/sh -c 'if [ "$$SERVICE_RESULT" = watchdog ]; then echo "EDGAR_WATCHDOG_KILLED=$$INVOCATION_ID"; fi > /var/lib/edgar-work/last-stop'

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now edgar-work edgar-serve
journalctl -u edgar-work -f
```

`edgard` writes JSON log lines to standard output, so journald keeps them. A value that looks like a token, a key or a URL's password, or that is the value of one of the workspace's credential variables, is written as `[redacted]`; see [the security model](../concepts/security-model.md#how-secrets-are-kept). It exits with code 2 when an `EDGAR_` variable is wrong and 1 when a part does not start; `Restart=on-failure` brings it back. Start `edgar-work` first: it runs the migrations.

With `WatchdogSec`, the worker tells systemd it is alive after each heartbeat that stamps its row, every 30 seconds while every pass is healthy and the database answers. A worker that stays stuck, lagging or cut off from its database for 10 minutes stops telling it, and systemd kills and restarts it. `NotifyAccess=all` lets the `systemd-notify` program the worker runs reach systemd. Without `WatchdogSec`, the worker sends nothing.

systemd tells the next start nothing about why the last one stopped, so the last three lines pass it on. After each stop, `ExecStopPost` writes `/var/lib/edgar-work/last-stop`: `EDGAR_WATCHDOG_KILLED` with the invocation id of the killed run when the watchdog killed it, and nothing otherwise. `EnvironmentFile` reads that file before the next start, and `StateDirectory` keeps the folder, owned by the service user. A worker that starts with `EDGAR_WATCHDOG_KILLED` queues one `unhealthy` [health notice](../guides/email.md#health-notices), "A worker of EDGAR <release> was restarted because it stopped answering its watchdog.", and logs `restarted by the watchdog`. The invocation id keys the notice, so it goes out once for each killed run. For a template unit `edgar-work@.service`, name the file with `%i`, such as `last-stop-%i`.

On `systemctl stop` or a deploy, `edgard` stops claiming steps, stops the steps it holds with their agent sessions and checks, puts their runs back in the queue, gives a notice or card write in flight 5 seconds to finish before it is retried later, and exits 0 within 20 seconds; the next process resumes each step once. `TimeoutStopSec=30` gives it that time, and `KillMode=mixed` sends the stop signal to `edgard` alone, so it stops its sessions and checks itself.

The worker count follows `[workers] processes`. Run `bun apps/edgard/src/main.ts workers` to print it. To run several worker processes, make a template unit `edgar-work@.service` and start that many.

## 6. The identity-aware proxy

`edgard`'s HTTP API refuses every request until an authentication extension is mounted. Behind Google Cloud's IAP:

1. Mount `googleIap({ domains: ['example.com'] })` in `edgar.config.ts`, and set `GOOGLE_IAP_AUDIENCE`. See [Google IAP](../guides/google-iap.md).
2. Put a reverse proxy on the machine that listens on the port the load balancer reaches, and forwards to `127.0.0.1:4100`. Keep `EDGAR_HOST` on loopback.
3. Make a load balancer backend service for the machine and turn on IAP for it.
4. Let only the load balancer and IAP's health checks reach the machine's port. Nothing else may reach `edgard`.
5. Grant roles in `[access]` in `edgar.toml`.
6. If an evidence provider is mounted, or an extension shares texts by link, let `GET /pub/*` through without sign-in, for example as its own path rule on the load balancer with IAP off. A forge fetches the images of a pull request from there with no sign-in, and anyone with a shared link reads its text there. `edgard` serves under `/pub/` only kept images by their 32-character random names and shared texts by their link's token, and answers 404 to anything else. Then set `EDGAR_PUBLIC_URL` on both `edgar-work` and `edgar-serve` to the address this proxy answers at, such as `https://edgar.example.com`: the worker links images with it and the API builds share links with it. Give `edgar-serve` the same six session variables as `edgar-work`, so it can read the runs folder. Without `EDGAR_PUBLIC_URL`, a pull request says "(image kept with the run)" in place of each image.
7. To let people connect MCP clients to `/mcp`, let `/mcp`, `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server` and `/oauth/*` through to `edgard` without sign-in, as for `/pub/*`: `edgard` checks the token itself, and an MCP client cannot pass the proxy's sign-in. Keep `/authorize` on the web console, behind sign-in, since that is where a member allows a client. Set both `EDGAR_PUBLIC_URL` and `EDGAR_WEB_URL` on `edgar-serve` to turn OAuth on. See [Connect an MCP client](../guides/mcp.md#connect-with-oauth).

Check it:

```bash
curl -s https://edgar.example.com/health
```

`/health` answers anyone with whether every check passes and the names of those that fail, nothing more. An Admin reads more with `edgar health`, or `GET /v1/health` signed in: each feeder's last failure with its code and time, the notices that died and the card write-backs that failed in the last 24 hours, the runs whose worker's lease expired and that nobody holds yet, the parked runs, whether claims are held, and the free disk of the runs folder. Anyone else is refused with `not_permitted`.

## 7. The web console

The console in `apps/web` is optional. It reads `EDGAR_API_ORIGIN` (where `edgard serve` listens) and `EDGAR_TIME_ZONE`, and forwards only the IAP header to the API. Give `edgard work` the same `EDGAR_TIME_ZONE`, since reminders keep their quiet hours in it. Run it under the service user, behind the same proxy. From a clone, build it with `bun run --cwd apps/web build` and start it with `bun run --cwd apps/web start`. From a release, run `node web/apps/web/server.js`; set `PORT` and `HOSTNAME` for where it listens.

Its sidebar holds three groups: Work (Home, Runs, Errors and Chat), Build (Agents, Integrations, then the screens of mounted extensions) and Workspace (Usage and Settings). Errors, Agents, Integrations and Usage show only to a workspace Admin; anyone else who opens them is told only an Admin sees them. In Integrations, an extension that feeds work opens its own page: what it brought in over the last 7 days, what came of each item, and a switch that pauses it with an optional reason. A paused feeder says who paused it, when and why. Under them, Projects lists the projects you can see; its heading shows or hides them, and the console remembers your choice. A long project list scrolls on its own, so your account stays at the foot of the sidebar. The account row opens a menu with Settings (⌘,), the appearance and Sign out.

## 8. Backups

`packages/runtime/host/edgar-backup` dumps the database from its container, checks that the dump reads back, and keeps the newest copies. Run it from a systemd timer as root, every six hours:

```ini
# /etc/systemd/system/edgar-backup.service
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/edgar-backup edgar-database-1 /srv/edgar/backups 28

# /etc/systemd/system/edgar-backup.timer
[Timer]
OnCalendar=*-*-* 00/6:17:00
Persistent=true

[Install]
WantedBy=timers.target
```

```bash
sudo install -m 755 -o root -g root packages/runtime/host/edgar-backup /usr/local/sbin/edgar-backup
sudo systemctl daemon-reload && sudo systemctl enable --now edgar-backup.timer
```

To restore, stop `edgard` and its workers, then load a dump into an empty database: `docker exec -i edgar-database-1 pg_restore -U edgar -d edgar --clean --if-exists < /srv/edgar/backups/edgar-<time>.dump`. Check a restore now and then on a scratch database, not only the dump.

## Keep it safe

- Keep `.env` mode 600 and owned by `edgar`. The pool users must not read it.
- Never give EDGAR Docker's own socket.
- Keep `edgard` on loopback. Reach it only through the proxy.
- Keep agent sessions off the other loopback services ([above](#keep-agent-sessions-off-local-services)).
- Read [Security model](../concepts/security-model.md) before you open it to your team.

## Next

- [Upgrades](upgrades.md)
- [Environment](../reference/environment.md)
