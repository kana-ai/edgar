# Email

The `email` extension sends EDGAR's notices by email, through SendGrid. It gives one capability:

- a **notifier** that sends pull requests ready for review, reviews done, questions and cards only a person can resolve, one mail per notice to a fixed list of addresses.

It only sends. Answers by email are not heard: answer with `edgar answer`, the web console or Slack.

## The smallest example

```ts
import { defineConfig } from '@edgar/core';
import { email } from '@edgar/extension-email';

export default defineConfig({
  extensions: [email({ to: ['team@example.com'] })],
});
```

```text
SENDGRID_API_KEY=SG....
EDGAR_EMAIL_FROM=edgar@example.com
```

## Set up SendGrid

1. Verify the address EDGAR sends from, as a single sender or a whole domain.
2. Create an API key with the **Mail Send** permission. Copy it (it starts with `SG.`) into `SENDGRID_API_KEY`.
3. Put the verified address in `EDGAR_EMAIL_FROM`.

## Options

| Option | Default                                              | Meaning                                                                                                      |
| ------ | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `to`   | none                                                 | The addresses each mail goes to, 1 to 20. Required.                                                          |
| `on`   | `pulls_ready`, `review_done`, `question`, `declined` | The notices sent. `ask` and `question_update` can be added. A notice of another kind is skipped, not failed. |

## Environment

| Variable           | Required | Meaning                                                  |
| ------------------ | -------- | -------------------------------------------------------- |
| `SENDGRID_API_KEY` | yes      | A SendGrid API key with Mail Send. It starts with `SG.`. |
| `EDGAR_EMAIL_FROM` | yes      | The verified sender address.                             |

The extension may reach `api.sendgrid.com` only.

## What it does

- Each mail has a short subject, the card, the summary, question or reason, the pull request links, and a link to the run's page when `edgard` has `EDGAR_WEB_URL` set ([Environment variables](../reference/environment.md#edgard)).
- It sends plain text and html, with every value escaped in the html.
- With Slack mounted too, each notice goes to both, each with its own retries, so one failing never sends the other twice. Updates to a question go only to the first notifier mount, in mount order, since they follow its thread.
- A notice SendGrid accepted is remembered by its operation id, so a retried notice is not sent again. A crash between SendGrid's answer and that record can still send one mail twice.

## When something fails

| You see                       | What to do                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| `error_email_unauthenticated` | The API key is wrong or revoked. Create a new one and set `SENDGRID_API_KEY`.       |
| `error_email_denied`          | Verify the sender in `EDGAR_EMAIL_FROM`, and give the key the Mail Send permission. |
| `error_email_invalid`         | Check the addresses in `to` and `EDGAR_EMAIL_FROM`.                                 |

Every code is in [Error codes](../reference/errors.md#email-extension). `extensions/email/README.md` has more detail.
