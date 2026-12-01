### Fixed

- A log line whose id or number is sometimes negative, such as `Message (-748481946): …` next to `Message (1280532002): …`, now counts as the same kind of error. Before, the minus sign made a second kind, so Errors listed one error twice. Sightings stored before this change keep the kind they had, so an error already split this way keeps its older row.
- The page of a feeder that no project reads from now says a project reads from it once its file has a `[[feeders]]` entry with its mount.
