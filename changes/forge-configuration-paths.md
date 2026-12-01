### Changed

- A forge now names the files it reads as its own configuration, and `pr.review` protects those, so a review never changes them in a person's pull request. For GitHub these are `.github/**` and `CODEOWNERS`, the same as before; a forge that names none adds nothing. Edgar's own configuration files stay protected on every forge.
