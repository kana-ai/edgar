### Fixed

- An email notice that SendGrid may have sent, after a server fault or no answer, is no longer sent a second time when EDGAR cannot record it. It now fails for good with `error_email_send_unrecorded`. Before, the failed record was only logged, so the retry found no record and sent the mail again. See [Email](docs/guides/email.md).
