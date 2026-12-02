### Changed

- A Vanta test that fails on vulnerabilities is now one item per project, each with the resources in that project's images and repositories and the versions that fix them. Before, it was one item, routed by the names of its packages. `edgar run card` also takes a Vanta test, by its id or link. See [Vanta](docs/guides/vanta.md#routing-to-projects).
- A Vanta test that keeps failing now raises its item again when other resources fail it, and archives the item of a project that has none left. Before, only a flip of the whole test was seen. After the update, each test that fails already, and was not stored as history by the new version, is raised once. See [Vanta](docs/guides/vanta.md).
