### Changed

- A setup step that fails now stops the run before any agent session starts in that checkout, with `error_setup_failed` naming the step and quoting the end of its output, after one more try within the step's tries. Before, the run went on in a checkout that was not ready, and only a later check failed. Setup without `EDGAR_CACHE_ROOT` ends the run with `error_setup_no_cache_folder`, and a slot environment another run holds makes the run wait before its agents start, as its checks already did.
