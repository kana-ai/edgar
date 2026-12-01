### Added

- Extensions can add screens to the web console. A screen is listed at the end of the sidebar's Build group for each person whose role may open it, and the console draws the document the extension's route answers with its own parts: tabs, filters, tables with a pager, markdown with Show more, editors, side-by-side compares, forms, confirmations and empty states, in light and dark and on a phone.
- `edgard` serves an extension's routes under `/v1/x/<mountId>/`, each with the least role that may call it. A route can call EDGAR's own routes as the person who asked, start a run that writes a text with the workspace's `writer` agent and read it back, and publish a text at a public link, which is refused while the text holds one of the workspace's secrets.
