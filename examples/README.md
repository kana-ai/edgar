# Examples

Each folder is a small workspace with a story. Read its README, then copy the folder out of the repository to try it. Every `edgar.toml` and `edgar.config.ts` here passes EDGAR's schemas today.

| Example                                                    | What it shows                                                                          | State                                                         |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| [team-linear-github](team-linear-github/README.md)         | A Linear card to a reviewed GitHub pull request, with access grants and the six agents | Files work; `card.to-pr` runs on a worker with agent sessions |
| [multi-service-checks](multi-service-checks/README.md)     | One repository with several services and their checks                                  | Files work; same note                                         |
| [custom-extension](custom-extension/README.md)             | Writing a feeder and a tool of your own                                                | Works with `edgar doctor`                                     |
| [self-hosting-vm](self-hosting-vm/README.md)               | A Linux VM behind Google's identity proxy                                              | Works                                                         |
| [dependency-alerts](dependency-alerts/README.md)           | Dependabot alerts feeding fixes                                                        | Design: needs the Dependabot feeder, not built yet            |
| [production-log-watcher](production-log-watcher/README.md) | Docker logs to incidents to fixes                                                      | Design: needs the Docker extension built in                   |
| [member-keys](member-keys/README.md)                       | Per-member subscription keys with rotation                                             | Design: not yet built                                         |

`tsconfig.json` in this folder lets the repository's checks type-check the examples' TypeScript against the code in `packages/` and `extensions/`. A copied workspace does not need it.

None of these folders holds a `.env`. Each README lists the variables to put in yours.

## Check an example

```bash
bun run edgar doctor "$PWD/examples/custom-extension"
```

Every example loads cleanly: `edgar doctor` reads all its files and fails only on the variables you have not set and on the database. `custom-extension` needs no token, so it is the one example you can check offline, with only the local database running. The others need their tokens in `.env`. `edgar doctor` writes a `.edgar/` cache folder into the workspace, so copy the folder out of the repository first.
