# Security policy

## Report a security problem

Do not open a public issue, pull request or discussion for a security problem.

Report it privately on GitHub: open the repository's **Security** tab and choose **Report a vulnerability**, or go straight to [the private report form](https://github.com/kana-ai/edgar/security/advisories/new). Give:

- The part of EDGAR that has the problem, such as `edgard`, the `edgar` command, the web console, the sandbox launcher or an extension.
- The release or commit you tested.
- The steps that show the problem, and what an attacker can do with it.
- Your name or handle, if you want credit.

Do not put secrets, tokens or personal data in the report. If the problem needs them to show, say so, and we will agree on a safe way to share them.

## What happens next

We confirm that we got your report. We check the problem, fix it and publish the fix. We tell you when the fix is public. Please keep the problem private until then.

## Supported versions

We fix security problems on the default branch and publish the fix in the next release. No version has been published yet; once one is, only the latest release gets fixes, so upgrade to it.

## Trust model

The full model is in [Security model](docs/concepts/security-model.md). In short:

- **Trusted:** the workspace folder and `edgar.config.ts`. `edgar.config.ts` and extensions are code that EDGAR runs with its own rights.
- **Untrusted:** work item text, comments, log lines and chat messages. EDGAR fences them before they reach a prompt, and they grant no authority.
- **Sessions are sandboxed.** Each agent session runs as its own user in a systemd unit, with a read-only file system except its checkout, and no network except loopback. It reaches model providers only through EDGAR's proxy.
- **Credentials stay in the daemon.** The proxy holds the provider keys in `edgard`'s memory. A session gets a short-lived session token. Agents never get push credentials.
- **Every HTTP request is signed in** by an authentication extension. Without one, the HTTP API refuses every request.

EDGAR does not protect against a malicious `edgar.config.ts` or extension, a compromised host or database server, or what the model provider sees. Agent sessions are sandboxed only on Linux.

## Scope

In scope: the code in this repository.

Out of scope: a service an extension connects to, such as GitHub, Linear, Slack or a model provider. Report a problem there to its owner. The database extension `pg_search` is a separate project; report problems in it to its maintainers.
