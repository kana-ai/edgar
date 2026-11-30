### Changed

- A pull request now adds its changelog entry as its own file under `changes/` instead of editing `CHANGELOG.md`, so two open pull requests no longer conflict there. `bun run release changelog <version>` moves the entries into `CHANGELOG.md` when a release is cut, and deletes the files. See [releasing](docs/operating/releasing.md#cut-a-release) and [CONTRIBUTING.md](CONTRIBUTING.md#changelog-entries).
