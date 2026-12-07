# Connect an MCP client

EDGAR serves its tools on `/mcp`: list and read runs, read their timelines, checks and changes, search memory, and, with the right role, retry, return or stop a run. Any MCP client can call them. A client that supports OAuth connects with the server address alone; any other client connects with a personal access token.

## How a connection signs you in

An OAuth connection and a personal access token both stand for you. EDGAR takes them only on `/mcp`; the HTTP API under `/v1` and the web console never accept one. A request still goes through your role in `[access]`, so a connection never does more than you could do signed in.

- **Read** caps every role you hold at Viewer. Its tools read runs, timelines, checks, changes and memory. Anything that acts, such as `runs_cancel` or `questions_answer`, is refused with `error_access_denied`.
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
- `GET /.well-known/oauth-protected-resource` (also under `/mcp`) names `/mcp` as the resource and `EDGAR_PUBLIC_URL` as its authorization server. `GET /.well-known/oauth-authorization-server` names `<EDGAR_WEB_URL>/authorize` for sign-in, `/oauth/token` and `/oauth/register`.
- `POST /oauth/register` registers a public client with no secret (`token_endpoint_auth_method` is always `none`). Each return address must be https, plain http on `127.0.0.1`, `[::1]` or `localhost`, or an app's own scheme such as `acme-desk://`, with no fragment. A loopback address matches on any port. The name is cut to 60 characters.
- `/authorize` needs the member signed in on the console. It takes only `response_type=code` and an S256 `code_challenge`, sends the app back only to an address it registered, and returns `state` and `iss` with the code. A code works once, for two minutes, for the same app, return address and PKCE verifier.
- `POST /oauth/token` takes `authorization_code` and `refresh_token` as a form. An access token works for one hour. Each refresh replaces both the access token and the refresh token, and the old refresh token stops working.
- Registering is limited to 30 requests a minute and the token endpoint to 300, per client address.

OAuth is on when both `EDGAR_PUBLIC_URL` and `EDGAR_WEB_URL` are set on `edgard serve`. A sign-in proxy in front of EDGAR must let `/mcp`, `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server` and `/oauth/` reach `edgard` with no sign-in, since EDGAR checks those itself, and keep `/authorize` on the console behind sign-in. See [Self-hosting](../operating/self-hosting.md#6-the-identity-aware-proxy).

## Connect with a personal access token

For a client without OAuth:

1. Open **Settings**, then **Connections**, and choose **Make a token**.
2. Give it a name you will recognize, such as `laptop`, pick **Read** or **Write**, and choose **Make token**.
3. Copy the **Token** and the **Server address**. In your client, add the server address and send the token as the header `Authorization: Bearer edgar_pat_...`.

The server address comes from `EDGAR_PUBLIC_URL`. When it is not set, Settings shows a placeholder: use the address people use to reach EDGAR, followed by `/mcp`.

## Revoke a token or an app

Open **Settings**, then **Connections**, choose **Revoke** next to the token or the app, then **Revoke token**. EDGAR refuses it at once as not authenticated (401), and it leaves the list. An app's refresh token stops working too, so the app must be allowed again. A revoked token never works again; make a new one instead. Connections shows when each was made and last used; EDGAR writes a use at most once a minute.
