### Fixed

- An answer to a question asked in Slack is posted once, even when the worker stopped right after posting it and before it noted that it had. Each answer now carries its own operation id, and a retried answer first reads the thread back and is skipped when it is already there. Before, such an answer could show twice. A chat extension can offer the same read-back through the channel's new optional `replied`.
