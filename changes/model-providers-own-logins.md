### Changed

- A model provider whose subscriptions are renewable logins now reads, stores and renews them itself. The OpenAI extension owns the ChatGPT login: reading the auth.json from `codex login`, the stored form, the renewal and when it is due. EDGAR keeps one generic login: the token a request is signed with, its account, the secrets to redact, and a renewal done once per credential at a time. Logins are stored, sent and renewed as before.
