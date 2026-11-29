# EDGAR on a Linux VM behind an identity proxy

A team runs EDGAR on one Linux VM in Google Cloud. People reach it only through Google's Identity-Aware Proxy (IAP), which signs every request. EDGAR checks that signature with the `google-iap` extension and gives each email its role from `[access]`.

## What is in this folder

```text
self-hosting-vm/
├── edgar.toml                # access grants, default role viewer, 2 worker processes with 2 slots
├── edgar.config.ts           # google-iap, linear, github, slack, claude-code
└── projects/api/edgar.toml   # the repository, a Linear feeder, one check
```

## The shape

```text
browser / edgar CLI
        |  https
        v
Google load balancer + IAP  --(signed header x-goog-iap-jwt-assertion)-->  VM
                                                                           |
                                         edgard serve  (127.0.0.1:4100 behind a local proxy)
                                         edgard work   (engine, sessions, model proxy)
                                         Postgres with pg_search
```

## Step by step

1. **Make the VM.** Any recent Linux with systemd and cgroup v2. Install Bun 1.4.5, Git, Docker (for the database) and the coding-agent command line you use.
2. **Get EDGAR.** Clone the repository to a folder owned by a service user, such as `edgar`, and run `bun install`.
3. **Start the database.** Use `compose.yaml`, or a Postgres server with `pg_search` and `vector`. Set a strong `EDGAR_DATABASE_PASSWORD`.
4. **Write the workspace.** Copy this folder to the service user's home. Write `.env`, mode 600:

   ```text
   EDGAR_DATABASE_URL=postgres://edgar:<password>@127.0.0.1:54329/edgar
   EDGAR_APPLICATION_DATABASE_URL=postgres://edgar_application:<password>@127.0.0.1:54329/edgar
   GOOGLE_IAP_AUDIENCE=/projects/<project number>/global/backendServices/<backend service id>
   LINEAR_API_KEY=<your Linear key>
   GITHUB_TOKEN=<your GitHub token>
   SLACK_BOT_TOKEN=xoxb-...
   SLACK_APP_TOKEN=xapp-...
   ANTHROPIC_API_KEY=<your Anthropic key>
   ```

5. **Leave the application role to EDGAR.** On start, `edgard work` migrates the database as the owner, then gives `edgar_application` its login with the password in `EDGAR_APPLICATION_DATABASE_URL`.
6. **Install the session launcher.** Copy `packages/runtime/host/edgar-session-run`, `edgar-sessions.slice` and `sudoers` into place, and make the agent users. A project with a `[stack]` also needs `edgar-stack-run`, a dedicated `edgar-stack` user with rootless Docker (lingering on, a sub-uid and sub-gid range, `slirp4netns`), never rootful Docker, and an nftables rule that drops the stack user's traffic to the metadata address, `meta skuid edgar-stack ip daddr 169.254.169.254 drop`, since stack containers have network access and the address hands out the VM's service account token. See [Self-hosting](../../docs/operating/self-hosting.md#4-agent-sessions) and [Dev stacks](../../docs/operating/self-hosting.md#dev-stacks).
7. **Run two services.** One `edgard serve` and one `edgard work`, each a systemd unit. The units are in [Self-hosting](../../docs/operating/self-hosting.md#5-systemd-units).
8. **Put IAP in front.** Make a backend service for the VM and turn on IAP for it. Copy its audience into `GOOGLE_IAP_AUDIENCE`. Allow traffic to the VM only from the load balancer.
9. **Check.** Run `bun run edgar doctor <workspace>`. With `google-iap` mounted, it also checks who gets in: it fails if `default_role` is `admin` with no `domains`, and warns if `EDGAR_HOST` is not a loopback address.

## Who gets in

- An account outside `example.com` is refused by `google-iap`.
- `ada@example.com` is an admin, `grace@example.com` an operator.
- Any other `example.com` account has no grant, so it gets `default_role`: `viewer`.

## Read more

- [Self-hosting](../../docs/operating/self-hosting.md)
- [Google IAP](../../docs/guides/google-iap.md)
- [Security model](../../docs/concepts/security-model.md)
