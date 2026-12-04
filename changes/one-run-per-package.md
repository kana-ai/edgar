### Fixed

- Two scanner findings about the same package in the same repository no longer start two runs and open two pull requests. Dependabot alerts, Aikido dependency findings and Vanta vulnerability tests name each package they are about, and a finding whose packages a running or waiting run of the project already fixes goes to that run, whichever scanner or severity started it. Triage also sees which packages and paths the project's other runs change. See [fix targets](docs/reference/configuration.md#feeders).
