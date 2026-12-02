### Changed

- A member credential and a workspace key name their model provider by the id of a mounted provider, not one of two fixed values. The API refuses an id no mounted runtime uses with `error_provider_not_mounted`, and the database no longer limits the column (migration `0057_credential_providers`). Workspace keys are the variables the mounted providers read, labelled by the provider, and a notice about a refused key names it as its provider does.
- A subscription may now be any value in the API; a provider whose subscriptions are not login files still takes one value with no spaces or line breaks, and refuses anything else with `error_credential_value_invalid`.
