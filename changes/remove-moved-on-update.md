### Removed

- The `moved_on` kind of `QuestionUpdate`, with its "The card was moved on. Picking it back up." reply in Slack and email. Nothing in EDGAR ever sent it. A notifier extension that handles it should drop that case, or it no longer type-checks.
