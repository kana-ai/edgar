# Email

The `email` extension sends EDGAR's notices by email, through SendGrid. It gives one capability:

- a **notifier** that sends pull requests ready for review, reviews done, questions and cards only a person can resolve, one mail per notice to a fixed list of addresses, and, when you turn them on, notices about EDGAR's own health.

It only sends. Answers by email are not heard, and a question mail says so in its last line: answer on the card or the pull request, in chat such as Slack, with `edgar answer`, or in the web console. The first answer counts.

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

| Option | Default                                              | Meaning                                                                                                                                                                                |
| ------ | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `to`   | none                                                 | The addresses each mail goes to, 1 to 20. Required.                                                                                                                                    |
| `on`   | `pulls_ready`, `review_done`, `question`, `declined` | The notices sent. `ask`, `ended`, `question_update` and `health` can be added; `ended` is how a run that never posted a notice ended. A notice of another kind is skipped, not failed. |

## Environment

| Variable           | Required | Meaning                                                  |
| ------------------ | -------- | -------------------------------------------------------- |
| `SENDGRID_API_KEY` | yes      | A SendGrid API key with Mail Send. It starts with `SG.`. |
| `EDGAR_EMAIL_FROM` | yes      | The verified sender address.                             |

The extension may reach `api.sendgrid.com` only.

## What it does

- Each mail has a short subject, the card, the summary, question or reason, a line "On behalf of" with the person's name when a person asked for the card, the pull request links, and a link to the run's page when `edgard` has `EDGAR_WEB_URL` set ([Environment variables](../reference/environment.md#edgard)).
- It sends plain text and html, with every value escaped in the html.
- With Slack mounted too, each notice goes to both, each with its own retries, so one failing never sends the other twice. Updates to a question go only to the first notifier mount, in mount order, since they follow its thread.
- A notice SendGrid accepted is remembered by its operation id, in the mount's own state in EDGAR's database, so a retried notice is not sent again. So is a notice that may have gone, after a server fault or no answer: EDGAR would rather miss one mail than send it twice. When such a notice cannot be remembered because EDGAR's database did not answer, it fails for good with `error_email_send_unrecorded` instead of being tried again. A crash between SendGrid's answer and that record can still send one mail twice.

## Health notices

Some states nobody notices by watching a queue. With `health` in `on`, EDGAR mails all of them; name single states instead, such as `on = ["declined", "unhealthy", "paused", "started", "stopped", "daily", "budget"]`, to pick them. A pause and its resume both send `paused`. Slack never posts them.

```ts
email({ to: ['oncall@example.com'], on: ['health'] });
```

| State       | Subject                                             | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `started`   | `EDGAR: Worker started`                             | A worker started its engine. Once per release in each 15 minutes, however many workers start, so a deploy or a restart loop sends one mail, and a later restart of the same release sends another.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `stopped`   | `EDGAR: Worker stopped`                             | A worker of a release is stopping on purpose, as for a deploy or a restart. Once per release in each 15 minutes, like `started`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `unhealthy` | `EDGAR: Unhealthy`                                  | A feed failed three polls in a row, a feed found no new item for its [`silent_after_days`](../reference/configuration.md#feeders), EDGAR paused a feed whose last cards changed nothing ([`pause_after_nothing`](../reference/configuration.md#feeders)), a worker stopped hearing the chat service, such as Slack, a worker went below its free disk floor ([`min_free_disk_gb`](../reference/configuration.md#limits)), systemd's watchdog restarted a worker that stopped answering it ([self-hosting](../operating/self-hosting.md#5-systemd-units)), or the workspace reached its daily or monthly money cap ([`daily_usd`](../reference/configuration.md#limits)), once per day or month. The mail names the feed, its project and the last failure's code or the days it stayed silent, or the worker's release, the chat service and the code it stopped with. A worker that stopped hearing the chat service sends one more `unhealthy` mail once it hears it again. |
| `paused`    | `EDGAR: Feed paused`                                | A feed was paused. Nothing pauses a feed yet, so this mail is not sent today.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `budget`    | `EDGAR: Run out of budget`                          | A run spent its whole budget and stopped. At most one mail an hour per mount; the others in that hour are dropped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `daily`     | `EDGAR: Daily summary`                              | Once a day from 08:00 UTC: how many runs started in the last 24 hours, and how many succeeded, failed, were cancelled or wait. A person who turned on Daily summary in Settings › Notifications also gets their own, in the 09:00 hour of [`EDGAR_TIME_ZONE`](../reference/environment.md): how many of the runs they started finished or failed in the last 24 hours, and how many wait on them now. It goes only to them, on the channels they chose, whatever `on` lists, and not at all on a day with nothing to say.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `test`      | `EDGAR: Test email`                                 | A person pressed Send a test in Settings › Notifications, or ran `edgar account notifications test`. It goes only to that person's sign-in address, whatever `on` lists.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `key`       | `EDGAR: A model key of yours is refused or limited` | A provider refused or limited one of a person's own model keys in Settings › Model keys while a run used it. It goes only to that person, on the channels they chose in Settings › Notifications, whatever `on` lists, at most once a day for each provider and state. It names the key's provider and kind, never its value.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Each mail says what happened in plain sentences, with a link to the run's page when it is about a run. It never carries a failure's message or a secret.

## When something fails

| You see                       | What to do                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| `error_email_unauthenticated` | The API key is wrong or revoked. Create a new one and set `SENDGRID_API_KEY`.       |
| `error_email_denied`          | Verify the sender in `EDGAR_EMAIL_FROM`, and give the key the Mail Send permission. |
| `error_email_invalid`         | Check the addresses in `to` and `EDGAR_EMAIL_FROM`.                                 |

Every code is in [Error codes](../reference/errors.md#email-extension). `extensions/email/README.md` has more detail.
