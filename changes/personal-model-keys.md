### Changed

- A member's stored subscription now pays only for the runs that member starts. Before, every member's subscription served every run, even when its owner had not lent it. A workspace can let members lend subscriptions with `lend_subscriptions = true` under the new `[credentials]` section of `edgar.toml`; it is off by default, and then lending a subscription is refused with `error_credential_lend_off`. API keys can still be lent. See [configuration](docs/reference/configuration.md#credentials).
- `edgar credentials list` and the Model keys page show only your own keys, an admin's included. The route also says whether the workspace lets subscriptions be lent, and the add-key dialog shows the Lend switch for a subscription only when it does.
