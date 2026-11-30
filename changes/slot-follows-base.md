### Fixed

- A run whose repository's default branch moved while it was being analyzed no longer gets stuck checking its change. The analysis made the run's checkout first, and the later checkout step kept it at the old commit while recording the new one as the base, so every check of the change failed to read its diff and was tried again every second until the run's deadline. A run's checkout now moves to the base it is asked for when it holds no changes.
