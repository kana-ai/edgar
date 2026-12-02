### Changed

- When the fixer cannot fix what the review upheld, the run ends with its reason on the card (`error_fix_refused`) instead of asking a person to pick between one more round, ship or stop. EDGAR always recommended stop there, and the answer added nothing it did not know. Other review loops that stop, such as one that outgrows its plan, still ask.
