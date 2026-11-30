# Member subscription keys

A team wants Claude subscriptions to pay for its runs, and API keys only as a last resort. A member's own subscription pays for the runs that member starts. When it has used up its limit, the workspace's subscriptions come next, and API keys last. A subscription never pays for a teammate's run unless the workspace allows lending subscriptions and its owner lends it.

## Set it up

1. **Set the sealing key.** Add `EDGAR_SECRET_KEY` to the workspace `.env`: 32 random bytes in base64, such as the output of `openssl rand -base64 32`. EDGAR seals every stored key with it (AES-256-GCM). Keep a copy: without the same key, stored keys cannot be read.
2. **Add workspace subscriptions, if you have them.** `CLAUDE_CODE_OAUTH_TOKEN` holds one subscription token, and `CLAUDE_CODE_OAUTH_TOKENS` holds several, separated by commas or newlines. They pay when the member's own subscription is resting.
3. **Keep a workspace key.** `ANTHROPIC_API_KEY` in `.env` pays when no subscription token is left. It is optional once members store keys.
4. **Each member stores a key.** Signed in as themselves, a member runs:

   ```text
   claude setup-token > token.txt
   edgar credentials add --provider anthropic --kind subscription < token.txt
   rm token.txt
   ```

   EDGAR reads the value from stdin, checks it with one tiny model call, and stores it sealed. It never shows the value again. A credential serves only its owner's runs, unless they add `--lent true` to lend it. Lending an API key is always allowed. Lending a subscription needs `lend_subscriptions = true` under `[credentials]` in `edgar.toml`, which is off by default; check your provider's terms before you turn it on.

## How a run picks a key

For a run a member started, the model proxy tries, in order:

1. the member's own subscription tokens;
2. subscription tokens other members lend, oldest first, only when `lend_subscriptions` is on;
3. the workspace subscription tokens from `.env`;
4. the member's own API keys;
5. API keys other members lend, oldest first;
6. the workspace key from `.env`.

A run nobody started, such as one a feed started, skips the steps that name the member.

- **Limits.** When the provider answers that a key is rate limited or out of quota (HTTP 429), the key rests until the reset time the provider gives, or one minute when it gives none. The proxy sends the same request with the next key, and so on down the list, each key once. The provider did not process the refused request, so nothing is paid twice. A workspace subscription token rests in the worker's memory until its reset.
- **Refused keys.** When the provider refuses a key (HTTP 401), it is marked `broken` and skipped. Its owner can check it again with `edgar credentials test <id>`, or remove it and add a new one.
- **Other errors** never move to the next key, so a bad request is not tried against everyone's keys.
- **Records.** Each request records which stored key paid for it, by id, never by value, next to the run's usage. A request the workspace key paid has no such record.

## Manage keys

| Command                                   | What it does                                                      |
| ----------------------------------------- | ----------------------------------------------------------------- |
| `edgar credentials list`                  | Your keys, without values. A workspace admin sees every member's. |
| `edgar credentials test <credentialId>`   | Checks a key now and records `active`, `limited` or `broken`.     |
| `edgar credentials remove <credentialId>` | Retires one of your keys. Only its owner can remove it.           |

To rotate a key, add the new one, then remove the old one. Requests already sent finish on the old key.

A removed key stays sealed in the database, so EDGAR keeps hiding its value if it ever shows up in a transcript.

## Files

`edgar.toml` and `edgar.config.ts` are a plain workspace with the `claude-code` extension. Member keys need no setting there.

## Read more

- [Command line: member credentials](../../docs/reference/cli.md#member-credentials)
- [Sessions and sandbox](../../docs/concepts/sessions-and-sandbox.md#the-model-proxy)
- [Environment: model providers](../../docs/reference/environment.md#model-providers)
