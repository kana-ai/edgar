### Fixed

- The worker's log now says why a model provider refused a session's call (`error_proxy_upstream_refused`, with the status and a short redacted reason). Until now such a call left only a usage row with no tokens.
