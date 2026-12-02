# Install

You can run EDGAR from a release or from a clone of this repository. A release needs no Bun; a clone is what you need to change EDGAR or to follow the [quickstart](quickstart.md) as written.

## What you need

| Tool                          | Version                  | Why                                                                                                                         |
| ----------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| [Bun](https://bun.sh)         | 1.4.5                    | Runs every part of EDGAR and installs its packages. The root `package.json` names this version in `packageManager`.         |
| [Node.js](https://nodejs.org) | 24.11 or later, below 25 | Runs the web console's server, and some development tools expect it. The root `package.json` names this range in `engines`. |
| Git                           | any recent               | Gets the code. Agent sessions also use Git.                                                                                 |
| Docker with Compose           | any recent               | Runs the database on your machine with `compose.yaml`.                                                                      |
| Linux with systemd            | any recent               | Only for agent sessions. The sandbox needs systemd. You can run everything else on macOS.                                   |

You also need an account and a token for each service you connect, such as a GitHub token or a Linear API key. Each [guide](../README.md#guides) says which token an extension needs.

## From a release

Each [release](https://github.com/kana-ai/edgar/releases) has a tarball for Linux on x64 and on arm64. Check it against `SHA256SUMS`, as [SECURITY.md](../../SECURITY.md#verify-a-release) shows, then unpack it:

```bash
mkdir -p /opt/edgar
tar xzf edgar-<version>-linux-x64.tgz -C /opt/edgar
/opt/edgar/bin/edgar help
```

| Path                      | What it is                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `bin/edgar`, `bin/edgard` | The command line and the server, compiled, so they need no Bun. Use them where this guide says `bun run edgar` and `bun run edgard`. |
| `web/apps/web/server.js`  | The web console. Run it with Node.js: `EDGAR_API_ORIGIN=http://127.0.0.1:4100 node server.js`.                                       |
| `host/`                   | The session launcher and its files, which [Self-hosting](../operating/self-hosting.md) installs.                                     |
| `skills/`                 | EDGAR's own skills for coding agents.                                                                                                |
| `VERSION`                 | The commit the release was built from.                                                                                               |

A release does not hold `compose.yaml`. Take it from the same tag, such as `https://raw.githubusercontent.com/kana-ai/edgar/v<version>/compose.yaml`, to [start the database](#start-the-database).

## From a clone

```bash
git clone https://github.com/kana-ai/edgar.git
cd edgar
bun install
```

`bun install` installs the packages of every app, package and extension in the repository.

## Run the commands

Run the two programs from the root of the repository:

| Program  | Command                                      | What it is                                                                            |
| -------- | -------------------------------------------- | ------------------------------------------------------------------------------------- |
| `edgar`  | `bun run edgar <command>`                    | The command line. See the [CLI reference](../reference/cli.md).                       |
| `edgard` | `bun run edgard [serve\|work\|all\|workers]` | The daemon: the API and the engine. See [Self-hosting](../operating/self-hosting.md). |

`bun run` runs the command from the root of the repository, so give `edgar` an absolute path to your workspace, such as `"$HOME/edgar-workspace"`.

## Start the database

EDGAR stores everything in Postgres with two extensions: `pg_search` and `vector` (0.7 or newer). The `compose.yaml` file at the root runs ParadeDB, which is Postgres with both extensions.

```bash
docker compose up -d database
```

The database listens on `127.0.0.1:54329`. Its owner role is `edgar`, and its database is `edgar`. The password is the value of `EDGAR_DATABASE_PASSWORD` when the volume is first made, or `edgar` when that is not set. `edgar init` writes a generated `EDGAR_DATABASE_PASSWORD` into the workspace `.env`, so the [quickstart](quickstart.md) starts the database with `docker compose --env-file <workspace>/.env up -d database`.

`pg_search` is licensed under the AGPL v3. EDGAR itself is Apache-2.0. EDGAR talks to the database over the network and does not include `pg_search`.

## Next

Follow the [quickstart](quickstart.md) to create a workspace and start EDGAR.
