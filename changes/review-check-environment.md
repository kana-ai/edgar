### Fixed

- A pull request review that cannot run the project's checks, because the environment they run in is not available (for example every stack slot is leased to another run), now says so on the pull request and ends with `error_slot_environment_failed`. Before, it said the checks did not pass, as if the pull request broke them.
