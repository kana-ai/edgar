### Fixed

- A card a person hands to EDGAR again after its run ended now starts its next run, even without any edit. Before, a card whose run was stopped or finished, then taken by a person and handed back, joined the old run and nothing happened, because a Linear feed that reads only EDGAR's cards never saw the card leave. The Linear feeder now tells when a person last handed the card to EDGAR's user, and a hand-over after the newest run ended starts the next one. A hand-over while the run still went on, or one EDGAR made itself, starts nothing.
- The Linear feed now reads a card's newest 50 history entries. It read the oldest 50, since Linear lists history newest first, so on a long card it could name the wrong person as the one who handed the card to EDGAR, or miss a recent hand-over.
