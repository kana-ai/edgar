### Fixed

- A run's changed files now show how many lines each one added and removed, and the Changes figure on the run page adds them up. Before, every file read "+0" and the figure read "+0 −0" even when the Changes tab showed the lines. The counts come from the same diff as the tab, so once a run's checkout is gone they read 0 again.
