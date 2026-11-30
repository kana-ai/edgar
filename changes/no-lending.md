### Changed

- A member's API key now pays only for the runs that member starts, as a subscription already does. EDGAR no longer lends any credential to teammates: `edgar credentials add` refuses `--lent`, the credentials list no longer has a `lent` field, the add-key dialog has no Lend switch, and a run nobody started uses only the workspace keys from `.env`. Migration `0042_no_lending` drops the lent flag from stored credentials. A request another member's key paid before this change still shows as paid by a lent key in its run.
