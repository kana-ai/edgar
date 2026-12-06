### Changed

- EDGAR records every card it files, with the log source and incident it tracks and the card's key, instead of relying only on hidden markers in the card's text. A card EDGAR filed never starts a run of its own on any mount, even once its marker is gone, and the next window counts a finding on its open card by the record. A ticket `edgar-self` filed stays EDGAR's own: a fault while EDGAR works on it files nothing, even after a person removes its marker.
- To have EDGAR work an incident card it filed, assign the card to EDGAR's account or ask EDGAR in a comment to take it. Deleting the hidden marker is no longer needed, except on a card filed so long ago that EDGAR no longer holds its filing.
