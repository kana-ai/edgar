### Changed

- Only a workspace Admin sees what runs cost. The Usage page, `edgar usage` and `GET /v1/usage` refuse anyone else, and the `usage_get` tool is gone from `/mcp`. The run list, the run page, a step's model requests, the agents pages and Chat messages leave the cost and the run's money cap out (`null` in the API) for a Viewer or an Operator, and Chat answers no longer tell them what was spent. Every cost is an estimate at API list prices, even for a request a Claude or ChatGPT subscription served, so the console now labels it "Est. cost" and the Usage page says so. See [configuration](docs/reference/configuration.md).
- Usage is listed in the sidebar and the command menu only for Admins, the people who can open it.
