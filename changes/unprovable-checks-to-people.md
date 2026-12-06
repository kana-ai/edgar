### Changed

- A review finding whose only demand is a proof the session cannot give, such as a live run against a real database server, no longer blocks a change. The reviewer and the bouncer are told the session has no network, no containers and no external services or real databases, and mark such a finding `"personCheck": true`; when the bouncer runs, only its own mark counts. A person check never goes to the fixer, never holds the review loop open and never stops a push, in `card.to-pr` and `card.revise` alike. The pull request stays a draft whose question names each person check, and its body lists them under "Checks a person must run". A person check survives a plan sent back, and one rated a blocker recommends stop. `pr.review` posts it open and never fixes it. Code defects still block as before.
- When a review stops a change, the card names each finding the review still upholds on its own line with its file, says the edits were not pushed and lists their files, and says what a person can do next.
- A card comment that says why a run ended, and a reply refused twice or a stored state that no longer reads, no longer names an internal step, and the run page link reads "Open run ENG-412". A failed run's comment says what to do next in the words of its failure's fix, once; a fault in EDGAR itself quotes neither its cause nor its fix. A step that reached its stage's time limit names the stage, as the project file does.

### Upgrade

- Do not roll back below this release while a run holds a draft for a person check, or a run's state or failure stores the new fields: an older release refuses them. Let those runs finish first.
