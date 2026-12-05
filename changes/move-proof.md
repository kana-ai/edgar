### Changed

- A triage move now carries a proof. When triage moves a finding to another project, it names one file in that project's repository that holds what the card names. EDGAR asks the forge whether the file is on the repository's default branch before it moves the card, and sends a move without a proof, or with one it does not find, back to triage once with why. When the forge cannot tell, the move goes on. The forge port has a new optional member, `hasPath`, which the GitHub forge answers through the contents API.
