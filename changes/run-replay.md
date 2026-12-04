### Added

- An Admin can replay a past card run on the current code with `edgar runs replay`, or `POST /v1/runs/:runId/replays`, to measure cost and quality. The replay starts at the same base commit, writes nothing to the card, chat, email or the forge, asks nobody, and ends before any branch with the change and its findings kept, also with the verifier off. See [replays](docs/concepts/work-items-and-runs.md#replays).
