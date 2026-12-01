### Changed

- A stored API key now keeps its last four characters as a hint, so you can tell your keys apart without ever seeing one again. Settings › Model keys shows it under the key, as "API key · ends in 4F2a". `edgar credentials list` and `edgar credentials add` return it as `hint`; a subscription has none, and a key stored before this change has none until it is added again. Migration `0044_credential_hints` adds the hint to stored credentials.
- The credentials list shows only your own keys, whatever your role. On the host's local socket it is now refused, like adding, testing and removing a key, since the local service account owns no keys.
