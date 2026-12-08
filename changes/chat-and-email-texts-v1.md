### Changed

- Slack and email say a question as the first version of EDGAR did. A chat question is the card, then one line: `Requires a human (@person): <the question>`. The tag moved into that line, so there is no "For @person:" line before the card. Buttons show each answer's plain label, with no "(recommended)" mark, and the line "Something else? Reply in this thread." is gone. A reply in the thread still answers.
- A card only a person can resolve starts with "Requires a human", in Slack and in its mail subject, instead of "Needs a person".
- A question mail's subject starts with "Requires a human:" instead of "Question:". Its text leaves out the recommended answer, and its last line is a plain statement: "Replies to this mail are not read. The card, the pull request, chat and the run page take answers."
- A pull request that stays a draft is announced as any other ready pull request: Slack no longer marks it "(draft)", and its mail subject starts with "Ready for review:" instead of "Draft:".
- A health mail's subject starts with "EDGAR needs a look:" instead of "EDGAR:". See [Email](docs/guides/email.md#health-notices).
