### Fixed

- Email and Slack now keep what they need between tries. Each mount gets its own small store in EDGAR's database, and a write replaces a value only when it names the version it read, so two workers never lose each other's change. An email whose first send was refused, for example with a rate limit, is now sent on its retry, once. A reply typed in a Slack question's thread is now heard as its answer, and people are reminded after `reminderHours`. Before, `edgard` gave mounts no store: such an email was never sent, and only a button answered a question.
