### Fixed

- Yarn 2 and later can install packages in agent sessions, checks and setup steps. The registry tunnel now allows `registry.yarnpkg.com`, and sessions get `YARN_HTTPS_PROXY` and `YARN_HTTP_PROXY`, since these Yarn versions ignore `HTTPS_PROXY`. Before, Yarn could not reach its registry, so an agent could not add or update a dependency in a Yarn project.
