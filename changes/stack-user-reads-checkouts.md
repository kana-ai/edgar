### Fixed

- The self-hosting guide no longer says membership of the service user's group lets the stack user read the runs' checkouts. Rootless Docker drops that group inside a stack's containers, so the app could not read its own files and the stack never turned healthy. The guide now gives the stack user a default ACL entry on the slots folder. See [self-hosting](docs/operating/self-hosting.md).
