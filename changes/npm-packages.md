### Added

- Each release now also publishes the SDK and the built-in extensions to npm, as `@kana-ai/edgar-core`, `@kana-ai/edgar-extension-linear` and so on, with npm provenance. A workspace installs them under their `@edgar/*` names with an npm alias, such as `"@edgar/core": "npm:@kana-ai/edgar-core@0.2.0"`, so its imports do not change. See [Releasing](docs/operating/releasing.md#use-the-sdk-from-npm).
