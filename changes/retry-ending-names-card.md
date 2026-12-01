### Fixed

- When a retried run ends without a pull request, its notice names the card by the key its first run had, such as ENG-412, instead of an internal id. A retry that starts from a later stage keeps no card key of its own, so the key is read from the first run of its chain.
