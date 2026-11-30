# Environment variables

This page lists every environment variable that EDGAR and its extensions read. EDGAR never prints a variable's value. `edgar doctor` says whether each one is set and where it came from.

## Where variables come from

- **The workspace `.env` file.** `edgar`, `edgar doctor` and `edgard`'s engine and API read it with the standard dotenv rules. A variable set in the process wins over the file.
- **The process environment.** `edgard` reads its own settings (the `EDGAR_` variables in [edgard](#edgard)) from the process only, never from `.env`. The API commands of `edgar` read `EDGAR_SOCKET`, `EDGAR_URL` and `EDGAR_TOKEN` from the process only.

Keep `.env` readable by its owner only (mode 600). `edgar init` writes it that way, and `edgar doctor` warns when others can read it.

## EDGAR

From `packages/configuration/src/environment/variables.ts`.

| Variable           | Default                      | Meaning                                                                                                                                                                                                                                                                                                                             |
| ------------------ | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EDGAR_WORKSPACE`  | `.`                          | The workspace folder `edgard` serves.                                                                                                                                                                                                                                                                                               |
| `EDGAR_HOST`       | `127.0.0.1`                  | The address `edgard` listens on: an IPv4 or IPv6 address, or `localhost`. `edgar doctor` warns when `google-iap` is mounted and this is not a loopback address.                                                                                                                                                                     |
| `EDGAR_PORT`       | `[server] port`, else `4100` | The port `edgard` listens on.                                                                                                                                                                                                                                                                                                       |
| `EDGAR_SOCKET`     | none                         | An absolute path, at most 100 characters. `edgard` also serves the API on this Unix socket, and `edgar` API commands use it.                                                                                                                                                                                                        |
| `EDGAR_RELEASE`    | `development`                | The release name stored with each run. Letters, digits, dots, dashes and underscores.                                                                                                                                                                                                                                               |
| `EDGAR_URL`        | none                         | The address of `edgard` for `edgar` API commands. https, or plain http only for `127.0.0.1`, `::1` or `localhost`.                                                                                                                                                                                                                  |
| `EDGAR_TOKEN`      | none                         | A token `edgar` sends with API commands, when a proxy in front of `edgard` asks for one.                                                                                                                                                                                                                                            |
| `EDGAR_SECRET_KEY` | none                         | 32 random bytes in base64 (44 characters), such as the output of `openssl rand -base64 32`. `edgard` seals each member's stored model credential with it (AES-256-GCM). Without it, member credentials are off and every run uses the workspace keys. Keep it in `.env`: losing or changing it makes stored credentials unreadable. |

## edgard

From `apps/edgard/src/configuration.ts`. Set all six session variables (`EDGAR_SESSION_ROOT` to `EDGAR_CLI`) or none of them. Without them, the worker runs every step except agent steps.

| Variable                     | Default                        | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EDGAR_SESSION_ROOT`         | none                           | Absolute path. Where session environment files are written for the launcher. It must match `SESSION_ROOT` in `/etc/edgar-sessions.conf`.                                                                                                                                                                                                                                                                                                                                                                  |
| `EDGAR_SLOTS_ROOT`           | none                           | Absolute path. Where each run's checkout (its slot) lives. It must match `SLOT_ROOT` in `/etc/edgar-sessions.conf`.                                                                                                                                                                                                                                                                                                                                                                                       |
| `EDGAR_MIRRORS_ROOT`         | none                           | Absolute path. Where Git mirrors of the repositories are kept.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `EDGAR_RUNS_ROOT`            | none                           | Absolute path. Where each run's folder lives. Large tool output from a session is kept there, outside the database.                                                                                                                                                                                                                                                                                                                                                                                       |
| `EDGAR_GUARD_ROOT`           | none                           | Absolute path. Where each session's guard socket is made.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `EDGAR_CLI`                  | none                           | The command that runs `edgar`, as absolute paths split by one space, such as `/usr/local/bin/bun /usr/local/lib/edgar/apps/cli/src/main.ts`. Agent sessions call it for the guard hook.                                                                                                                                                                                                                                                                                                                   |
| `EDGAR_PROXY_PORT`           | `0`                            | The loopback port of the model proxy. `0` picks a free port.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `EDGAR_REGISTRY_TUNNEL_PORT` | `0`                            | The loopback port of the registry tunnel, the HTTPS proxy that sessions, checks and setup steps reach package registries through. `0` picks a free port. Pin it, with `EDGAR_PROXY_PORT`, to [keep agent sessions off local services](../operating/self-hosting.md#keep-agent-sessions-off-local-services).                                                                                                                                                                                               |
| `EDGAR_SESSION_PATH`         | `/usr/local/bin:/usr/bin:/bin` | The only `PATH` agent sessions and project checks see: absolute folders split by a colon. The runtime command lines (`claude`, `codex`) must be in one of them.                                                                                                                                                                                                                                                                                                                                           |
| `EDGAR_CACHE_ROOT`           | none                           | The folder where EDGAR keeps the tools and Go modules it installs for projects, and `projects/<name>`, the folder each project's `[[setup]]` steps write. With it, each new checkout gets the tools its repository pins and its checks and setup steps run, installed with mise, and its Go modules downloaded with the Go it pins; see [Self-hosting](../operating/self-hosting.md#tools-go-modules-and-native-libraries). Setup steps also need it to equal `CACHE_ROOT` in `/etc/edgar-sessions.conf`. |
| `EDGAR_PUBLIC_URL`           | none                           | The address the internet reaches `edgard serve` at, such as `https://edgar.example.com`. https, or plain http only for `127.0.0.1`, `::1` or `localhost`. Set it on `edgard work`. With it, a pull request shows each image an evidence provider kept, from `<EDGAR_PUBLIC_URL>/pub/<name>`. See [Evidence](../concepts/extensions.md#evidence).                                                                                                                                                          |
| `EDGAR_WEB_URL`              | none                           | The address people open the web console at, such as `https://edgar.example.com`. https, or plain http only for `127.0.0.1`, `::1` or `localhost`. With it, every Slack message links its run's page, `<EDGAR_WEB_URL>/runs/<run id>`.                                                                                                                                                                                                                                                                     |
| `EDGAR_WATCHDOG_KILLED`      | none                           | The 32-character systemd invocation id of the worker run that the watchdog last killed. The worker unit's `ExecStopPost` writes it for the next start; do not set it by hand. A worker that starts with it sends one `unhealthy` health notice. See [self-hosting](../operating/self-hosting.md#5-systemd-units).                                                                                                                                                                                         |

## Database

| Variable                         | Read by                      | Meaning                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EDGAR_DATABASE_URL`             | `edgard`, `edgar`            | The owner's database URL. The name is set by `[database] url_variable`. Used to run migrations, and by `edgar run demo` and `edgar events`.                                                                                                                                                                                                                                 |
| `EDGAR_APPLICATION_DATABASE_URL` | `edgard`                     | The application role's URL (`edgar_application`). The name is set by `[database] application_url_variable`. It must sign in as `edgar_application`, a different role than the owner URL, with a password of at least 16 characters from `A-Z`, `a-z`, `0-9`, `_` and `-`. On start, the engine (`edgard work` or `edgard all`) gives the role its login with this password. |
| `EDGAR_DATABASE_PASSWORD`        | `compose.yaml`               | The password of the `edgar` role in the local database container. Defaults to `edgar`. `edgar init` writes a generated one into `.env`; pass it with `docker compose --env-file <workspace>/.env`.                                                                                                                                                                          |
| `EDGAR_DATABASE_OWNER_URL`       | database tests, `kysely-ctl` | The owner URL that the database tests and `packages/database`'s migration scripts use. Not read by `edgard`.                                                                                                                                                                                                                                                                |

## Model providers

`edgard`'s model proxy reads these from the workspace environment. It sends them to the provider and never gives them to an agent session. A session gets a short-lived session token instead.

| Variable                   | Provider host       | Meaning                                                                                                                           |
| -------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `CLAUDE_CODE_OAUTH_TOKEN`  | `api.anthropic.com` | One Claude subscription token, from `claude setup-token`.                                                                         |
| `CLAUDE_CODE_OAUTH_TOKENS` | `api.anthropic.com` | Several Claude subscription tokens, separated by commas or newlines, so a workspace can pool the subscriptions of several people. |
| `ANTHROPIC_API_KEY`        | `api.anthropic.com` | An Anthropic API key.                                                                                                             |
| `OPENAI_API_KEY`           | `api.openai.com`    | An OpenAI API key, used after every stored ChatGPT login and API key.                                                             |

When `EDGAR_SECRET_KEY` is set, members can also store their own credentials with `edgar credentials add` (see [Member credentials](cli.md#member-credentials)). For `api.anthropic.com`, the proxy uses Claude subscription tokens first and API keys only as a last resort:

1. every stored subscription token, lent or not: the one of the member who started the run first, then the others, oldest first;
2. the workspace subscription tokens, in the order they are listed, each once;
3. the stored API keys of the member who started the run, then the API keys other members lend, oldest first;
4. `ANTHROPIC_API_KEY`.

For `api.openai.com`, the proxy uses ChatGPT logins first and API keys only as a last resort:

1. every stored ChatGPT login, lent or not: the one of the member who started the run first, then the others, oldest first;
2. the stored API keys of the member who started the run, then the API keys other members lend, oldest first;
3. `OPENAI_API_KEY`.

Without `EDGAR_SECRET_KEY`, only the workspace variables are used, in the same order.

When the provider rate limits a credential (HTTP 429), it rests until the reset the provider gives, or one minute when it gives none. When the provider refuses it (HTTP 401), it is marked broken. Either way, the proxy sends the same request with the next credential, until the list ends. Each credential is tried at most once per request, and no other answer moves on, so a request the provider may have processed is never sent twice. A stored credential keeps its state in the database, and a broken one is skipped until its owner tests it again. A workspace subscription token rests in the worker's memory, keyed by a hash of its value: until its reset when it is limited, for a week when it is refused, or until `edgard` restarts.

On a ChatGPT login, the proxy sends the Codex request to the ChatGPT backend (`chatgpt.com/backend-api/codex`) with the login's access token and account, instead of to `api.openai.com`. It renews the access token five minutes before it expires, or after a 401 and then sends the request once more, and saves the new tokens before it uses them. See [Codex: use a ChatGPT plan](../guides/codex.md#use-a-chatgpt-plan).

On a subscription token, the proxy adds the `oauth-2025-04-20` beta flag and puts Claude Code's system line first in the request when the runtime did not send it, as the Messages API asks of a subscription. Claude Code and the Agent SDK already send it.

`edgard` also reads `GITHUB_TOKEN`, or the three `GITHUB_APP_` variables, to give Git its credentials for private mirrors on `github.com`. Git gets the token, or an installation token of the App that is valid at that moment, only through its credential helper, at each fetch.

## Extensions

Each extension declares its variables in its environment schema. A mount can read a variable under another name (see [Configuration](configuration.md#edgarconfigts)).

| Variable                              | Extension                   | Required         | Meaning                                                                                                             |
| ------------------------------------- | --------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_TOKEN`                        | `github`                    | one of the two   | A GitHub token, at most 500 characters.                                                                             |
| `GITHUB_APP_ID`                       | `github`                    | one of the two   | A GitHub App's id. Set with `GITHUB_APP_INSTALLATION_ID` and `GITHUB_APP_PRIVATE_KEY`, never with `GITHUB_TOKEN`.   |
| `GITHUB_APP_INSTALLATION_ID`          | `github`                    | one of the two   | The id of the App's installation on the account that owns the repositories.                                         |
| `GITHUB_APP_PRIVATE_KEY`              | `github`                    | one of the two   | A private key of the App, as PEM text; a literal `\n` counts as a line break.                                       |
| `LINEAR_API_KEY`                      | `linear`                    | yes              | A Linear API key, at most 200 characters.                                                                           |
| `SLACK_BOT_TOKEN`                     | `slack`                     | yes              | A Slack bot token. It starts with `xoxb-`.                                                                          |
| `SLACK_APP_TOKEN`                     | `slack`                     | no               | A Slack app-level token for Socket Mode. It starts with `xapp-`. Without it, EDGAR posts but does not hear answers. |
| `SENDGRID_API_KEY`                    | `email`                     | yes              | A SendGrid API key with the Mail Send permission. It starts with `SG.`.                                             |
| `EDGAR_EMAIL_FROM`                    | `email`                     | yes              | The verified sender address of every mail.                                                                          |
| `CLAUDE_CODE_OAUTH_TOKEN`             | `claude-code`, `claude-sdk` | one of the three | A Claude subscription token.                                                                                        |
| `CLAUDE_CODE_OAUTH_TOKENS`            | `claude-code`, `claude-sdk` | one of the three | Several Claude subscription tokens, separated by commas or newlines.                                                |
| `ANTHROPIC_API_KEY`                   | `claude-code`, `claude-sdk` | one of the three | An Anthropic API key.                                                                                               |
| `OPENAI_API_KEY`                      | `codex`                     | yes              | An OpenAI API key.                                                                                                  |
| `GOOGLE_IAP_AUDIENCE`                 | `google-iap`                | yes              | `/projects/<project number>/global/backendServices/<backend service id>`.                                           |
| `GOOGLE_APPLICATION_CREDENTIALS_JSON` | `google-cloud-logging`      | yes              | A service account key, as JSON text.                                                                                |
| `AIKIDO_CLIENT_ID`                    | `aikido`                    | yes              | The id of an Aikido REST API client with the `issues:read` right.                                                   |
| `AIKIDO_CLIENT_SECRET`                | `aikido`                    | yes              | The secret of that client.                                                                                          |
| `VANTA_CLIENT_ID`                     | `vanta`                     | yes              | The client id of a Manage Vanta API application.                                                                    |
| `VANTA_CLIENT_SECRET`                 | `vanta`                     | yes              | The secret of that application.                                                                                     |
| `UPTIMEROBOT_API_KEY`                 | `uptimerobot`               | yes              | The account's read-only UptimeRobot API key.                                                                        |

The `docker` extension reads no variables.

## Web console

From `apps/web/src/library/api/configuration.ts`.

| Variable           | Default  | Meaning                                                                        |
| ------------------ | -------- | ------------------------------------------------------------------------------ |
| `EDGAR_API_ORIGIN` | required | The http or https origin `edgard` answers on, such as `http://127.0.0.1:4100`. |
| `EDGAR_TIME_ZONE`  | `UTC`    | The IANA time zone clocks are shown in, such as `Europe/Paris`.                |

## Inside an agent session

A session starts with an empty environment. EDGAR sets only these variables, from `packages/runtime/src/sandbox/environment.ts`:

| Variable                                          | Value                                                                                                                                                                                                      |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PATH`                                            | The checkout's toolchain folder, then the value of `EDGAR_SESSION_PATH`, by default `/usr/local/bin:/usr/bin:/bin`. The toolchain folder holds the programs of the tools EDGAR installed for the checkout. |
| `GOMODCACHE`, `GOPROXY`, `GOTOOLCHAIN`, `GOFLAGS` | With `EDGAR_CACHE_ROOT` set: the module cache EDGAR filled, `off`, `local` and `-mod=mod -buildvcs=false`. Go then works with no network. An agent cannot add a dependency the cache does not hold.        |
| `HOME`                                            | A folder inside the checkout's `.git`, so it never shows in a diff.                                                                                                                                        |
| `CODEX_HOME`                                      | `/var/tmp`, the session's own private folder, so Codex starts fresh in each session and never meets files another session wrote.                                                                           |
| `LANG`, `TZ`                                      | `C.UTF-8`, `UTC`                                                                                                                                                                                           |
| `EDGAR_AUTOMATED`                                 | `1`                                                                                                                                                                                                        |
| `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`           | EDGAR's model proxy on loopback.                                                                                                                                                                           |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`             | The session token, not a real key.                                                                                                                                                                         |
| `EDGAR_PROJECT_CACHE`                             | With `EDGAR_CACHE_ROOT` set: `<EDGAR_CACHE_ROOT>/projects/<project>`, the folder the project's `[[setup]]` steps fill. Sessions read it and cannot write it.                                               |

Project checks and `[[setup]]` steps get the same `PATH`, with the read-only copies of the workspace scripts first when [`[checks] scripts`](configuration.md#checks) is set, `HOME`, `LANG`, `TZ`, `EDGAR_AUTOMATED`, Go variables and `EDGAR_PROJECT_CACHE`, the registry tunnel as `HTTPS_PROXY`, and no model variables. A check writes the checkout and reads `EDGAR_PROJECT_CACHE`; a setup step reads the checkout and writes `EDGAR_PROJECT_CACHE`.

A check of a run's change also gets `EDGAR_CHANGED_PATHS`: the paths the change touched, relative to the checkout, one per line, so a check can work only on the part that moved, such as building one service of many. It is set and empty when the change touched nothing. It is unset for a setup step and for a check on a copy of the base commit, where the change is not known: a check should then do everything.
