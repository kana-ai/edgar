### Fixed

- A run that waits on its deploy, a merge or the pull request limit no longer says "Waiting on you" in its header or in the Timeline key. Only a question or an approval reads that way; other waits name what they wait for, such as "Waiting for the deploy".
- A finished merge wait says when the pull request merged or closed, such as "Merged at 01:22", and the deploy step has a plain name.
- A live run page no longer asks the server for up to 20 files' changes on every refresh, which could pass the request limit and show "Too many requests". It now fetches the lines of each file when you open it.
