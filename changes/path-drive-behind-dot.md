### Fixed

- The check that keeps a path inside a checkout is stricter and agrees with Linux. A drive path is refused even behind `./` or after `..`. A backslash is read both as part of a name, as Linux reads it, and as a folder separator, and the path is refused when either reading leaves the checkout or reaches `.git`. A file is now read or written at the path that was checked, also when the checkout's folder is reached through a link.
