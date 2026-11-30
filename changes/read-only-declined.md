### Changed

- A run for a card from someone outside the team now ends right after it posts its plan as an answer, as `cancelled` with `error_flow_read_only`, and the Runs list shows it as declined. Before, it went on to the checkout step and failed there, so an answer that worked as intended looked like a failure.
