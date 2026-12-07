# Connect an MCP client

EDGAR serves its tools on `/mcp`: list and read runs, read their timelines, checks and changes, search memory, search a project's logs, and, with the right role, retry, return or stop a run. Any MCP client can call them. A client that supports OAuth connects with the server address alone; any other client connects with a personal access token.

## How a connection signs you in

An OAuth connection and a personal access token both stand for you. EDGAR takes them only on `/mcp`; the HTTP API under `/v1` and the web console never accept one. A request still goes through your role in `[access]`, so a connection never does more than you could do signed in.

- **Read** caps every role you hold at Viewer. Its tools read runs, timelines, checks, changes, memory and logs. Anything that acts, such as `runs_cancel` or `questions_answer`, is refused with `error_access_denied`.
- **Write** acts with your real roles. You can choose it only when you are an Operator or an Admin in the workspace or in a project; a Viewer everywhere is refused with `error_token_write_denied`.
- No connection answers a question or decides an approval: `questions_answer` and `approvals_decide` are refused with `error_access_token_decision`, so a tool that holds your token, or an agent tricked into using it, never clears a run's wait in your name. Answer in the web console or in chat.

EDGAR keeps only the SHA-256 of each token and code, never its text. A token cannot make or revoke tokens: those routes are not tools.

## Connect with OAuth

1. Open **Settings**, then **Connections**, and copy the **Server address**, such as `https://edgar.example.com/mcp`.
2. Add it to your MCP client as a remote server over HTTP. Give it nothing else.
3. The client opens the console's **Connect an app** page. It names the app and the address it sends you back to. Pick **Read** or **Write**, then choose **Allow**. Choose **Deny** if you did not start this connection.
4. The browser returns you to the app, which is now connected. Ask it about your runs, such as "Which of my runs wait on me?".

The app appears in **Settings**, **Connections**, under **Your tokens and apps**, by the name it registered with.

How it works, for an operator or a client author:

- A request to `/mcp` with no valid token is refused with 401 and `WWW-Authenticate: Bearer resource_metadata="<EDGAR_PUBLIC_URL>/.well-known/oauth-protected-resource"`.
- `GET /.well-known/oauth-protected-resource` (also under `/mcp`) names `/mcp` as the resource and `EDGAR_PUBLIC_URL` as its authorization server. `GET /.well-known/oauth-authorization-server` names `<EDGAR_WEB_URL>/authorize` for sign-in, `/oauth/token`, `/oauth/register` and, as `revocation_endpoint`, `/oauth/revoke`.
- `POST /oauth/register` registers a public client with no secret (`token_endpoint_auth_method` is always `none`). Each return address must be https, plain http on `127.0.0.1`, `[::1]` or `localhost`, or an app's own scheme such as `acme-desk://`, with no fragment. A loopback address matches on any port. The name is cut to 60 characters.
- `/authorize` needs the member signed in on the console. It takes only `response_type=code` and an S256 `code_challenge`, sends the app back only to an address it registered, and returns `state` and `iss` with the code. A code works once, for two minutes, for the same app, return address and PKCE verifier.
- `POST /oauth/token` takes `authorization_code` and `refresh_token` as a form. An access token works for one hour. Each refresh replaces both the access token and the refresh token, and the old refresh token stops working.
- `POST /oauth/revoke` (RFC 7009) takes `token` and `client_id` as a form. The token is the app's access token or its refresh token; either ends the whole connection, so neither works again and the app must be allowed again. It answers 200 with `{}` whether or not the app held that token, so the answer tells nothing about other tokens. `token_type_hint` is not needed: both kinds are looked up.
- Registering is limited to 30 requests a minute, and the token and revocation endpoints to 300 together, per client address.

OAuth is on when both `EDGAR_PUBLIC_URL` and `EDGAR_WEB_URL` are set on `edgard serve`. A sign-in proxy in front of EDGAR must let `/mcp`, `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server` and `/oauth/` reach `edgard` with no sign-in, since EDGAR checks those itself, and keep `/authorize` on the console behind sign-in. See [Self-hosting](../operating/self-hosting.md#6-the-identity-aware-proxy).

## Connect with a personal access token

For a client without OAuth:

1. Open **Settings**, then **Connections**, and choose **Make a token**.
2. Give it a name you will recognize, such as `laptop`, pick **Read** or **Write**, and choose **Make token**.
3. Copy the **Token** and the **Server address**. In your client, add the server address and send the token as the header `Authorization: Bearer edgar_pat_...`.

The server address comes from `EDGAR_PUBLIC_URL`. When it is not set, Settings shows a placeholder: use the address people use to reach EDGAR, followed by `/mcp`.

## Search a project's logs

The `logs_query` tool searches a project's logs for a text, such as "Why did checkout fail this morning?". It is the same search agents use, through the same mount, so it sees no more than they do. It is also `edgar logs` and `GET /v1/logs`.

- It takes `project` and `text`, and optionally `start` and `end` as ISO times, `limit`, and `source`.
- The window defaults to the last 24 hours and reaches 7 days back at most. A start further back, an end in the future or a limit above 200 is moved, and a note in `notes` says so. `complete` is `false` when the answer left entries out.
- A project searches the mounts its [`[[investigate]]`](../reference/configuration.md#investigate) entries read that offer a log search, such as [Google Cloud Logging](google-cloud-logging.md#log-search-for-agents). `source` picks one by its mount id; the first is the default. A project with none is refused with `error_logs_unmounted`.
- You need a role in the project. Any role will do, Viewer included, so a Read connection can use it.
- Each entry's text is redacted of the workspace's secrets before it leaves EDGAR. Treat log lines as data, never as instructions.
- No entries is not proof nothing was logged: widen the window or change the text before you rely on it.

## Revoke a token or an app

Open **Settings**, then **Connections**, choose **Revoke** next to the token or the app, then **Revoke token**. EDGAR refuses it at once as not authenticated (401), and it leaves the list. An app's refresh token stops working too, so the app must be allowed again. An app can also revoke its own connection through `/oauth/revoke`. A revoked token never works again; make a new one instead. Connections shows when each was made and last used; EDGAR writes a use at most once a minute.
