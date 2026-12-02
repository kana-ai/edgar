### Fixed

- A card from an outside author never makes EDGAR ask a person. When the planner of such a card asks a question instead of planning, the question is posted on the card as EDGAR's read-only answer and the run ends with `error_flow_read_only`, as a plan does. Before, the question went to the team's question channel and the run waited for someone to answer it.
