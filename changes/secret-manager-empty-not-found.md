### Fixed

- An empty secret in Google Cloud Secret Manager now reads as not found, as it does in the environment store, so an extension that falls back when a secret is missing falls back here too. Before, it was refused as an invalid value, and a version whose payload Google sent without data failed as a malformed answer.
