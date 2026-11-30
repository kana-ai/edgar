### Fixed

- The `vanta` extension's `internalPulls` now deactivates a pull request Vanta names by its title when EDGAR signs in to GitHub as an App installed on all of the organization's repositories. GitHub never shows an App the organization's private repository count, so EDGAR could not tell that it saw every repository, and it filed every such pull request instead of deactivating it. It now asks the installation, and an installation on chosen repositories still counts as not seeing them all. See [Deactivate internal pull requests](docs/guides/vanta.md#deactivate-internal-pull-requests).
