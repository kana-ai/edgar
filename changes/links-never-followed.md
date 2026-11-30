### Security

- edgard no longer follows a link inside a run's checkout or run folder when it reads a file there. A file to commit, a test file copied onto the base commit, a toolchain pin file and a run file shown in the console must be a regular file with no link anywhere on its path, and the file opened is checked to be the one at that path, so a link swapped in at the last moment is refused too. A commit that would read such a file stops with `error_path_outside`. Copying test files onto the base commit no longer writes through a folder the repository holds as a link.
