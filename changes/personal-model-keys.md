### Changed

- A member's stored subscription now pays only for the runs that member starts. Before, every member's subscription served every run, even when its owner had not lent it. A subscription cannot be lent: lending one is refused with `error_credential_lend_off`, and a subscription stored as lent before is no longer shown as lent. API keys can still be lent.
- `edgar credentials list` and the Model keys page show only your own keys, an admin's included. The add-key dialog shows the Lend switch only for an API key.
