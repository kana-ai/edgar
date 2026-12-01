### Fixed

- Code that EDGAR quotes in a pull request review, a reply to a review, or a card's pull request body now shows as code. Before, each backtick was escaped, so names such as `request.orgId` showed with literal backticks around them. Mentions, links and other markup in EDGAR's text stay inert, inside and outside code.
