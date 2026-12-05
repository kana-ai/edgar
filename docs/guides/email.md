# Email

The `email` extension sends EDGAR's notices by email, through SendGrid, and fills one slot: a notifier.

## What it does

- It sends one mail per notice to every address in `to`. By default that is pull requests ready for review, reviews done, questions, and cards only a person can resolve.
- When you turn them on, it also mails notices about EDGAR's own health. See [Health notices](#health-notices).
- Each mail has a short subject, the card, and the summary, question or reason. It has a line "On behalf of" with the person's name when a person asked for the card, and the pull request links. It links the run's page when `edgard` has `EDGAR_WEB_URL` set. See [Environment variables](../reference/environment.md#edgard).
- It sends plain text and html, with every value escaped in the html.
- With Slack mounted too, each notice goes to both, each with its own retries, so one failing never sends the other twice.
- It only sends. Answers by email are not heard, and a question mail says so in its last line: answer on the card or the pull request, in chat such as Slack, with `edgar answer`, or in the web console. The first answer counts.

### Health notices

Some states nobody notices by watching a queue. With `health` in `on`, EDGAR mails all of them. Name single states instead to pick them, such as `on: ['declined', 'unhealthy', 'paused', 'started', 'stopped', 'daily', 'budget']`. Slack never posts them in a channel.

| State       | Subject                                             |
| ----------- | --------------------------------------------------- |
| `started`   | `EDGAR: Worker started`                             |
| `stopped`   | `EDGAR: Worker stopped`                             |
| `unhealthy` | `EDGAR: Unhealthy`                                  |
| `paused`    | `EDGAR: New work paused or resumed`                 |
| `budget`    | `EDGAR: Run out of budget`                          |
| `daily`     | `EDGAR: Daily summary`                              |
| `test`      | `EDGAR: Test email`                                 |
| `key`       | `EDGAR: A model key of yours is refused or limited` |

When each is sent:

- **`started`**: a worker started its engine. It is sent once per release in each 15 minutes, however many workers start. A deploy or a restart loop sends one mail, and a later restart of the same release sends another.
- **`stopped`**: a worker of a release is stopping on purpose, as for a deploy or a restart. Once per release in each 15 minutes, like `started`.
- **`unhealthy`**: one of these happened.
  - A feed failed three polls in a row. A poll that a rate limit refused is not a failure: it counts toward nothing, the feed keeps the refusal as its last failure, unless it is already counting failures in a row, so the health page shows the rate-limit code and when it happened, and the feed is polled again when the limit resets, at most an hour later.
  - A feed found no new item for its [`silent_after_days`](../reference/configuration.md#feeders).
  - EDGAR paused a feed whose last cards changed nothing ([`pause_after_nothing`](../reference/configuration.md#feeders)).
  - A worker stopped hearing the chat service, such as Slack. It sends one more `unhealthy` mail once it hears it again.
  - A worker went below its free disk floor ([`min_free_disk_gb`](../reference/configuration.md#limits)).
  - systemd's watchdog restarted a worker that stopped answering it. See [Self-hosting](../operating/self-hosting.md#5-systemd-units).
  - The workspace reached its daily or monthly money cap ([`daily_usd`](../reference/configuration.md#limits)), once per day or month.

  The mail names the feed, its project and the last failure's code or the days it stayed silent. For a worker, it names the release, the chat service and the code it stopped with.

- **`paused`**: new work in the workspace was paused, or resumed. Each pause and each resume sends one mail, which says which it was and, for a pause, why.
- **`budget`**: a run spent its whole budget and stopped. At most one mail an hour per mount; the others in that hour are dropped.
- **`daily`**: once a day from 08:00 UTC: how many runs started in the last 24 hours, and how many succeeded, failed, were cancelled or wait. A person who turned on Daily summary in Settings › Notifications also gets their own, in the 09:00 hour of [`EDGAR_TIME_ZONE`](../reference/environment.md). It says how many of the runs they started finished or failed in the last 24 hours, and how many wait on them now. It goes only to them, on the channels they chose, whatever `on` lists, and not at all on a day with nothing to say.
- **`test`**: a person pressed Send a test in Settings › Notifications, or ran `edgar account notifications test`. It goes only to that person's sign-in address, whatever `on` lists.
- **`key`**: a provider refused or limited one of a person's own model keys in Settings › Model keys while a run used it. It goes only to that person, on the channels they chose in Settings › Notifications, whatever `on` lists. It is sent at most once a day for each provider and state. It names the key's provider and kind, never its value.

Each mail says what happened in plain sentences, with a link to the run's page when it is about a run. It never carries a failure's message or a secret.

## Before you start

- A SendGrid account.
- A sender address SendGrid verified, as a single sender or a whole domain. See SendGrid's [Sender Identity](https://www.twilio.com/docs/sendgrid/for-developers/sending-email/sender-identity) page.
- A SendGrid API key with the **Mail Send** permission. See SendGrid's [API Keys](https://www.twilio.com/docs/sendgrid/ui/account-and-settings/api-keys) page.

## Set it up

1. In SendGrid, verify the address EDGAR sends from.
2. Create an API key with the **Mail Send** permission.
3. Put the key and the address in the workspace `.env`:

   ```text
   SENDGRID_API_KEY=SG....
   EDGAR_EMAIL_FROM=edgar@example.com
   ```

4. Mount it in `edgar.config.ts` with the addresses that get the mail:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { email } from '@edgar/extension-email';

   export default defineConfig({
     extensions: [email({ to: ['team@example.com'] })],
   });
   ```

5. Run `edgar doctor <workspace>`.

For health mail to an on-call list, mount it a second time:

```ts
email({ to: ['oncall@example.com'], on: ['health'] }, { id: 'email-health' });
```

No project file lines are needed.

## Options

| Option | Type            | Default                               | Allowed values                 | What it does            |
| ------ | --------------- | ------------------------------------- | ------------------------------ | ----------------------- |
| `to`   | list of emails  | none (required)                       | 1 to 20 addresses              | Where each mail goes.   |
| `on`   | list of strings | `pulls_ready`, `question`, `declined` | notice kinds and health states | Which notices are sent. |

`on` takes these values:

- Notice kinds: `pulls_ready`, `review_done`, `question`, `declined`, `ended`, `ask`, `question_update` and `health`. `ended` reaches only the person who started a run, on their own choices, whatever `on` lists; the `to` addresses are never mailed how a run ended. `review_done` is still accepted, but a review done reaches only the person who asked for it, by chat or by email to their sign-in address, and the `to` addresses are never mailed it; see [Who hears a notice](../concepts/workflows.md#who-hears-a-notice). `health` turns on every health state.
- Health states, one at a time: `started`, `stopped`, `unhealthy`, `paused`, `budget`, `daily`, `test` and `key`.

A notice of a kind not in `on` is skipped, not failed.

## Environment variables

| Variable           | Required | What it is                                                       |
| ------------------ | -------- | ---------------------------------------------------------------- |
| `SENDGRID_API_KEY` | yes      | A SendGrid API key with Mail Send. It starts with `SG.`. Secret. |
| `EDGAR_EMAIL_FROM` | yes      | The verified sender address.                                     |

A mount can rename each variable with its second argument, as in [Extensions](../concepts/extensions.md#mounting).

## Hosts it reaches

| Host               | Why                       |
| ------------------ | ------------------------- |
| `api.sendgrid.com` | SendGrid's mail send API. |

Calls go over https only, and the extension never follows a redirect.

## What it writes back

Nothing outside the mail it sends. It keeps the operation ids of the mails it sent in the mount's own state, in EDGAR's database.

## Limits

- A notice SendGrid accepted is remembered by its operation id, so a retried notice is not sent again. So is a notice that may have gone, after a server fault or no answer: EDGAR would rather miss one mail than send it twice.
- When such a notice cannot be remembered because EDGAR's database did not answer, it fails for good with `error_email_send_unrecorded` instead of being tried again.
- A crash between SendGrid's answer and that record can still send one mail twice. SendGrid's mail send takes no idempotency key.
- Updates to a question go only to the first notifier mount, in mount order, since they follow its thread. With Slack mounted first, email gets no updates.
- A `budget` mail goes out at most once an hour per mount.

## Errors

| Code                           | When                                                     | Fix                                                                            |
| ------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `error_email_unauthenticated`  | SendGrid refused the API key.                            | Create a new key and set `SENDGRID_API_KEY`.                                   |
| `error_email_denied`           | SendGrid does not let the key send.                      | Verify the sender, and give the key Mail Send.                                 |
| `error_email_invalid`          | SendGrid refused the mail as invalid.                    | Check the addresses in `to` and `EDGAR_EMAIL_FROM`.                            |
| `error_email_rate_limited`     | SendGrid limits the key.                                 | Wait. EDGAR tries again on its own.                                            |
| `error_email_unavailable`      | SendGrid did not answer.                                 | Wait. EDGAR tries again.                                                       |
| `error_email_redirected`       | SendGrid answered with a redirect.                       | Check that no proxy redirects calls to SendGrid.                               |
| `error_email_fetch_refused`    | EDGAR refused a URL that is not a declared host.         | Report it. This is a bug in the extension.                                     |
| `error_email_bad_answer`       | SendGrid's answer could not be read.                     | Report it with the logged cause.                                               |
| `error_email_unexpected`       | SendGrid answered with a status EDGAR does not classify. | Report it with the logged cause.                                               |
| `error_email_send_unrecorded`  | A mail may have gone, and EDGAR could not record it.     | Check that `edgard` reaches its database. The run page still shows the notice. |
| `error_email_state_unreadable` | EDGAR could not read which notices were already sent.    | Check that `edgard` reaches its database. EDGAR tries again.                   |

Every code is in [Error codes](../reference/errors.md#email-extension).

## Troubleshooting

| You see                        | What to do                                                                                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| No mail arrives                | Check `to`, the spam folder, and SendGrid's activity feed.                                                                   |
| Some notices never mail        | Add their kind to `on`.                                                                                                      |
| No health mail                 | Add `health`, or the states you want, to `on`.                                                                               |
| Email gets no question updates | Updates go only to the first notifier mount, in mount order.                                                                 |
| A reply to a mail does nothing | Answers by email are not heard. Answer on the card or the pull request, in chat, with `edgar answer`, or in the web console. |
