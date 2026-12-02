### Changed

- A Vanta test that fails on vulnerabilities is now one item per project, each with the resources in that project's images and repositories and the versions that fix them. Before, it was one item, routed by the names of its packages. `edgar run card` also takes a Vanta test, by its id or link. See [Vanta](docs/guides/vanta.md#routing-to-projects).
