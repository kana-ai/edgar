# Email

Lets Edgar send its notices by email, through SendGrid.

## What it does

- Sends one mail per notice to every address in `to`: pull requests ready for review, reviews done, questions and cards only a person can resolve, by default.
- Each mail has a short subject, the card, on whose behalf by name when a person asked for it, what happened or what is asked, the pull request links, and the run's page when `edgard` has `EDGAR_WEB_URL` set.
- Remembers the operation id of each mail SendGrid accepted, or may have accepted after a server fault or no answer, so a retried notice is not sent again.
- With `health` in `on`, also mails EDGAR's own health: a worker started or stopped, a feed unhealthy, a run out of budget (at most once an hour), and a daily summary. See the [email guide](../../docs/guides/email.md#health-notices).

It only sends. Answers by email are not heard.

## Setup

1. In SendGrid, verify the sender address Edgar sends from (a single sender or a domain).
2. Create an API key with the **Mail Send** permission. Copy it (it starts with `SG.`) into `SENDGRID_API_KEY`.
3. Set `EDGAR_EMAIL_FROM` to the verified sender address.
4. Mount the extension with the addresses that get the mail:

```ts
email({ to: ['team@example.com'] });
```

## Options

| Option | Default                                              | What it is                                                                                                                  |
| ------ | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `to`   | none                                                 | The addresses each mail goes to, 1 to 20.                                                                                   |
| `on`   | `pulls_ready`, `review_done`, `question`, `declined` | The notices sent. Also `ask`, `ended`, `question_update` and `health`. A notice of another kind is not sent, as no failure. |

## Environment

| Variable           | Needed for                                           |
| ------------------ | ---------------------------------------------------- |
| `SENDGRID_API_KEY` | Everything. Starts with `SG.`.                       |
| `EDGAR_EMAIL_FROM` | Everything. The verified sender address of the mail. |

## Not done yet

- A crash between SendGrid accepting a mail and Edgar remembering it can send that mail twice. A mail SendGrid dropped after a server fault or no answer is not sent again. SendGrid's mail send takes no idempotency key yet.
- Updates to a question go to the first notifier mount only, so with Slack mounted first, email gets no updates.
