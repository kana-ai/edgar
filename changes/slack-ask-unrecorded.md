### Fixed

- When EDGAR posts a question in Slack but cannot store that the question is open, or cannot store that it was closed, it now tries the notice again instead of moving on. The retry finds the post in Slack, records the question then, and never posts it twice. Before, the question was posted but forgotten: a reply in its thread was not heard as the answer, and no reminder came. A closed question could also keep getting reminders. A host with no store for extensions records nothing, as before.
