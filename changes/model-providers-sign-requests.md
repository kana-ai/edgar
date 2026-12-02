### Changed

- Each model provider extension now says which calls its clients may make and what each body must look like, signs the requests it sends, and tests a credential with its own smallest call. EDGAR's model proxy checks and forwards requests without knowing any provider.
- Adding a member credential or testing a workspace key for a provider that no mounted runtime calls now fails with `error_provider_not_mounted`, instead of calling that provider.
