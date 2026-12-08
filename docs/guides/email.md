# Email

The `email` extension sends EDGAR's notices by email, through SendGrid, and fills one slot: a notifier.

## What it does

- It mails every address in `to`, the workspace's admins, about a feed or a credential a person must fix and a problem only an admin can fix, whatever `on` lists. See [Health notices](#health-notices). Pull requests, questions and cards only a person can resolve go to chat channels, never to this list; see [Who hears a notice](../concepts/workflows.md#who-hears-a-notice).
- A person's own notices, such as a review done of a change they asked for, go to the same `to` addresses, with the person's address leading the subject (`For ada@example.com: ...`), so nobody outside `to` ever gets a mail from EDGAR. With `personal` set to `self`, they go instead to the address the person signed in with, when they hear them by email.
- Each mail has the same headline as the chat message, as its subject after the state and as its first line: the card's key, then the kind of change and the summary for a ready pull request or a review done, whose summary is its pull request's title, or the title for a question, then the source in lower case. It also has the summary, question or reason, and a review done shows its merge risk, as the chat message does, and ends with what the review did. It has a line "On behalf of" with the person's name when a person asked for the card, and the pull request links, and a link to the original finding when a feeder wrote one. A title that arrived as JSON is read as [Titles that arrive as JSON](../concepts/work-items-and-runs.md#titles-that-arrive-as-json) says. It links the run's page when `edgard` has `EDGAR_WEB_URL` set. See [Environment variables](../reference/environment.md#edgard).
- It sends plain text and html, with every value escaped in the html.
- With Slack mounted too, each notice goes where the reporting table sends it, each mount with its own retries, so one failing never sends the other twice.
- It only sends. Answers by email are not heard, and a question mail says so in its last line: "Replies to this mail are not read. The card, the pull request, chat and the run page take answers." `edgar answer` works too. A question mail's subject starts with `Requires a human:`, as does a card only a person can resolve, and its text leaves out the recommended answer. A pull request that stays a draft is mailed as any other ready pull request, under `Ready for review:`.

### Health notices

Some states nobody notices by watching a queue. With `health` in `on`, the default, EDGAR mails the ones a person must fix. Slack never posts them in a channel.

| State       | Subject                                                          |
| ----------- | ---------------------------------------------------------------- |
| `unhealthy` | `EDGAR needs a look: Unhealthy`                                  |
| `test`      | `EDGAR needs a look: Test email`                                 |
| `key`       | `EDGAR needs a look: A model key of yours is refused or limited` |

When each is sent:

- **`unhealthy`**: one of these happened.
  - A feed failed three polls in a row for a reason a person must fix, such as a refused credential. A poll that a rate limit refused is not a failure: it counts toward nothing, the feed keeps the refusal as its last failure, unless it is already counting failures in a row, so the health page shows the rate-limit code and when it happened, and the feed is polled again when the limit resets, at most an hour later. Failures that may pass on their own, such as an outage, send no mail.
  - A feed found no new item for its [`silent_after_days`](../reference/configuration.md#feeders).
  - EDGAR paused a feed whose last cards changed nothing ([`pause_after_nothing`](../reference/configuration.md#feeders)).

  - The workspace reached its [`daily_usd` or `monthly_usd`](../reference/configuration.md#limits) money cap, once for that day or month.
  - A folder of a worker fell below [`min_free_disk_gb`](../reference/configuration.md#limits), once a day for each folder.
  - EDGAR paused new work because worker processes crashed again and again, once for each such pause.

  The mail names the feed, its project and the last failure's code or the days it stayed silent, or says what the problem is and what still runs.

- **`test`**: a person pressed Send a test in Settings › Notifications, or ran `edgar account notifications test`. It goes where that person's own notices go (see `personal`), whatever `on` lists.
- **`key`**: a provider refused or limited one of a person's own model keys in Settings › Model keys while a run used it. It goes only to that person, on the channels they chose in Settings › Notifications, whatever `on` lists. It is sent at most once a day for each provider and state. It names the key's provider and kind, never its value.

A person who turned on Daily summary in Settings › Notifications gets their own, in the 09:00 hour of [`EDGAR_TIME_ZONE`](../reference/environment.md). It says how many of the runs they started finished or failed in the last 24 hours, and how many wait on them now. It goes only to them, on the channels they chose, whatever `on` lists, and not at all on a day with nothing to say.

A worker that started, stopped, was restarted by its watchdog or lost the chat service for a while, a pause or a resume by a member, and a run that spent its budget send no mail: the logs, the health page and the Usage page show them.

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

For health mail to a second list, mount it a second time:

```ts
email({ to: ['oncall@example.com'] }, { id: 'email-health' });
```

No project file lines are needed.

## Options

| Option     | Type            | Default         | Allowed values                 | What it does                                                                                                                                                                |
| ---------- | --------------- | --------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `to`       | list of emails  | none (required) | 1 to 20 addresses              | Where each mail goes.                                                                                                                                                       |
| `on`       | list of strings | `health`        | notice kinds and health states | Which optional notices are sent. A problem for the admins is sent whatever it lists.                                                                                        |
| `personal` | string          | `list`          | `list`, `self`                 | Where a person's own notice goes: `list`, the `to` addresses, naming the person in the subject, so only `to` ever gets mail; `self`, the address the person signed in with. |

`on` takes these values:

- Notice kinds: `pulls_ready`, `review_done`, `question`, `declined`, `ended`, `ask`, `question_update` and `health`. Every kind but `health` is still accepted, so an older configuration still loads, and `edgar doctor` warns about each, but the `to` addresses are never mailed it: the reporting table sends those to chat or to one person; see [Who hears a notice](../concepts/workflows.md#who-hears-a-notice). `health` turns on every health state.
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
