### Fixed

- A cancelled run no longer leaves its card in review. When a member cancels a run, a card the run left working or in review moves to `waiting`, with the member who asked for the run, as when EDGAR stops a run. A quiet stop moves the card back to `working` and still tells nobody. A card closed or taken where it came from, or a run a step declined, is left as before.
