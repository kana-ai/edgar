### Fixed

- A retried run keeps its dev stack slot. A retry works in the checkout and the stack slot of the run it retries, but that run had failed, so the next run to ask for a slot took it, and its stack was replaced with the other run's code while the retry was still checking against it. The hourly sweep could also take the stack down under the retry. A slot now stays leased while any retry of its run still goes. A retried run's screenshots are taken of that same stack, where before it found no stack and showed none.
