### Changed

- Settings offers the model providers the mounted runtimes use, by the names they declare, instead of two fixed ones. The credentials route answers them as `providers`: the id, name, key labels, and whether a subscription is a token, which Settings takes, or a login file, which `edgar credentials add` takes. A key whose provider is no longer mounted is shown by its id. `ModelProvider` gains `name`.
