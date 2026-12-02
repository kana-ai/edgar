# Connect Claude Code over MCP

EDGAR serves its tools on `/mcp`: list and read runs, read their timelines, checks and changes, search memory, and, with the right role, retry, return or stop a run. Any MCP client can call them. This page connects your own Claude Code with a personal access token.

## How a token signs you in

A personal access token stands for you. EDGAR takes it only on `/mcp`; the HTTP API under `/v1` and the web console never accept one. A request with a token still goes through your role in `[access]`, so a token never does more than you could do signed in.

- A **read** token caps every role you hold at Viewer. Its tools read runs, timelines, checks, changes and memory. Anything that acts, such as `runs_cancel` or `questions_answer`, is refused with `error_access_denied`.
- A **write** token acts with your real roles. You can make one only when you are an Operator or an Admin in the workspace or in a project; a Viewer everywhere is refused with `error_token_write_denied`.
- No token answers a question or decides an approval: `questions_answer` and `approvals_decide` are refused with `error_access_token_decision`, so a tool that holds your token, or an agent tricked into using it, never clears a run's wait in your name. Answer in the web console or in chat.

EDGAR keeps only the SHA-256 of a token, never its text, so it shows the token once, when you make it. A token cannot make or revoke tokens: those routes are not tools.

## Make a token and connect

1. Open **Settings**, then **Connections**, and choose **Make a token**.
2. Give it a name you will recognize, such as `laptop`, pick **Read** or **Write**, and choose **Make token**.
3. Copy the command EDGAR shows under **Connect Claude Code** and run it in a terminal:

   ```text
   claude mcp add --transport http edgar https://edgar.example.com/mcp --header "Authorization: Bearer edgar_pat_..."
   ```

4. Start Claude Code and ask it about your runs, such as "Which of my runs wait on me?".

The address in the command comes from `EDGAR_PUBLIC_URL`. When it is not set, Settings shows a placeholder: put the address people use to reach EDGAR in its place. A sign-in proxy in front of EDGAR must let requests to `/mcp` through, since EDGAR checks the token itself.

## Revoke a token

Open **Settings**, then **Connections**, choose **Revoke** next to the token, then **Revoke token**. EDGAR refuses it at once as not authenticated (401), and it leaves the list. A revoked token never works again; make a new one instead. Connections shows when each token was made and last used; EDGAR writes a use at most once a minute.
