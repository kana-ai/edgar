### Fixed

- An agent's reply is read even when the agent wrote prose around its JSON. EDGAR reads the whole reply, else its last code fence, else the last JSON object in it, so prose before the object, a fenced block inside an explanation, or a stray closing fence after the object no longer sends the reply back to the agent, which started a whole new session. The step's schema still decides whether the answer is right.
- A long text no step acts on is cut at a word instead of refused: the reviewer's and the bouncer's reasons and finding summaries, the analyst's cause, evidence and locations, the verifier's reasons and summary of the change, the fixer's and the merger's refusals, the merger's account of how it resolved a conflict, the reviser's changes, answers, refusals, notes and question, the investigator's summary and findings, and the note of a scanner close. Ids, paths, options and the commit message keep their limits.
- A triage answer that leaves out its `facts` list cites none, and its decision stands, instead of counting as an answer that could not be read.

A run waiting at a deploy goes on unchanged: no step, stage or jump changed, and every stored state still reads.
