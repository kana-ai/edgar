# @edgar/extension-openai

The OpenAI model provider. The `codex` runtime calls OpenAI's Responses API through it, so mounting `codex` brings it along.

It tells EDGAR's model proxy:

- where calls go: `api.openai.com`, under the proxy path `/openai`, with clients given `/openai/v1`;
- which variables a session's client reads, `OPENAI_BASE_URL` and `OPENAI_API_KEY`, which hold the proxy's URL and the session token, never a real key;
- which workspace variable holds the API key: `OPENAI_API_KEY`;
- which calls clients may make, the Responses call, and the schema its body must match, which refuses hosted tools and stored references;
- how a request is signed: an API key goes to the OpenAI API, a member's ChatGPT login to the ChatGPT backend with its account;
- how a credential is tested: an API key with a small call, a ChatGPT login by reading it;
- how an answer reports the tokens it used, so each call is priced;
- how a limited credential rests: on the one model it was limited on, until the reset durations OpenAI's rate-limit headers name;
- how a ChatGPT login is read from the auth.json that `codex login` writes, stored without any API key in the file, and renewed with its refresh token five minutes before its access token expires, or after a 401;
- how a text is embedded, with the API key; nothing in EDGAR uses it yet, so no text is sent to be embedded.

```ts
import { openai } from '@edgar/extension-openai';
```
