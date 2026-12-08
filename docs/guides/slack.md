# Slack

The `slack` extension lets EDGAR talk with people in Slack, and fills two slots: a notifier and a channel.

## What it does

- **Notifier.** It posts pull requests ready for review, questions, approvals and cards only a person can resolve, where [Who hears a notice](../concepts/workflows.md#who-hears-a-notice) sends them. It also sends a person their own notices as direct messages, such as a review done of a change they asked for, which is also posted in the `requests` channel.
- **Channel.** It hears answers (a button, a reply in the thread, or a direct message) and asks (a mention or a direct message). EDGAR answers an ask in the thread, or files it as work.

It listens with Socket Mode, so EDGAR needs no public URL. The channel runs only when `SLACK_APP_TOKEN` is set.

### Messages EDGAR posts

- A question a run waits on is posted, then repeated in its thread with one button per answer, at most five, each with its plain label; the recommended answer's button stands out by its colour only. The repeat says it in one line, `Requires a human (@person): <the question>`, tagging whoever it is for. A reply in the thread still answers it. A question the run asks again in that thread is one message with its buttons, as [What a run's thread hears](#what-a-runs-thread-hears) says.
- An approval has **Approve** and **Deny** buttons, tied to one version of what is approved. EDGAR hears a press on them, but refuses it: recording approvals is not yet built.
- The message that a pull request is ready for review names the card's key, linked to the card, then the kind of change and its summary, which is never a link, such as `ENG-412 - Bug-fix: Stop the crash`. For a finding a scanner or a log wrote, the summary ends with the mount it came from in lower case, such as `(scanner)`, linked to the original finding. A finding whose card is not filed yet has no key, so the message starts with the summary alone. A title that arrived as JSON is read as [Titles that arrive as JSON](../concepts/work-items-and-runs.md#titles-that-arrive-as-json) says. When the feed files a card on its tracker for the item, the key is that card's key.
- A pull request ready for review starts with "On behalf of @person" when a person asked for the card. That is whoever assigned it to EDGAR, or asked EDGAR in a comment to take it, else its author. For a GitHub issue it is the person who opened it, and for a card EDGAR filed from Slack, the colleague who asked. It tags the Slack account they linked, else the account Slack finds for their address, and names them otherwise; see [Who hears a notice](../concepts/workflows.md#who-hears-a-notice). The comment EDGAR leaves on the card when it opens the pull request names them too, without a tag.
- A question, a card only a person can resolve, and a finished run told to the person who asked for it share one shape: the card's key linked to the card, its title as plain text and where it came from in lower case, linked to the original finding when there is one, then what it is and one sentence, never cut: `Requires a human:` and the question for a question, or what the person must do for a card only a person can resolve, and `Done:` and what happened for a finished run, which never asks anything. A pull request that stays a draft is announced as any other ready pull request, with no mark. The full text, with any log, the recommended answer and where to answer, stays on the card and the run's page. No message adds a last line of pull requests or a run link.
- A review done has the same shape as the message that its pull request is ready: the same headline, from the pull request's title, the pull request and the merge risk, then what the review did on the last line: "Performed the requested review and fixes." when EDGAR was asked to review a pull request and applied every finding, "Applied the changes asked for in review." when it acted on a person's review of its own pull request and did every point, or each point not done with its reason, and why the push is held for a person when it is.
- Every post carries a hidden operation id, so a lost answer is read back instead of posted twice.

### What a run's thread hears

- When EDGAR ends a run because it failed, ran out of time, waited too long or was parked, Slack hears nothing: its card comment says why it stopped, and links its run's page by the card's key, such as "Open run ENG-412".
- When a run's card is closed while its question waits, the question's thread says "No longer needed. Now cancelled." once. Any other cancel, from the run's page or by EDGAR itself, and a quiet stop, are told nowhere.
- When a member answers a question, from Slack, the web app or a comment on the card, the run's latest thread says "Answered by <name>: <the answer>. Picking it back up." once, when the run takes the answer. An answer given in Slack that EDGAR cannot take gets a reply in its thread saying why, such as a Slack address that is no member's, and that the question is still open. It names the person, never their address. An answer from someone who is not a member names nobody.
- When the run then asks another question, it goes into the same thread as one message, "Requires a human again (@person): <question>", with that question's buttons. It tags whoever answered there last, found as every person a notice names is, or names them when Slack knows them by neither a linked account nor their address. A reminder in the thread tags the account each person has linked at the time it is posted. The card is not posted again, also when nobody answered there yet.
- A button of an earlier message answers the question the run waits on now when the run asks the same question again, such as one more fix round, and that question still offers the option. Else EDGAR refuses the press and says in the thread "This question is closed: the run already moved on." When the run waits on a different question, it adds "Answer the latest message in this thread." A press on an option the newest question no longer offers changes nothing, and the thread says "This answer is no longer offered. Answer the latest message in this thread." The web app and email answers work the same way.
- A person who assigns a card to themselves while EDGAR works on it takes the card, unless EDGAR handed it to them. The run's latest thread says "This has been taken by <name>." once, and EDGAR cancels the run without a second line. A card assigned to EDGAR keeps its run. Only a Linear feeder with `assigned: 'me'` notices this today. See [Linear](linear.md#taking-cards-the-way-a-single-queue-does).

### Answers and reminders

- EDGAR keeps each open question in the mount's own state, in its database. A reply typed in a question's thread is heard as its answer, as a button press is. When the thread holds several open questions, it answers the newest. An answer the run cannot use leaves its question open, so people can answer it again and are still reminded. A reply under a closed question is a message to EDGAR; while the run picks an answer up, its question is still open and another reply is told it is closed.
- When nobody answered for `reminderHours`, EDGAR reminds people under the question. It reminds again each time that long passes, for as long as the run waits on a person at that question. EDGAR checks every 10 minutes. Each check asks EDGAR's own record of the run and forgets every question that is closed, wherever and by whomever it was answered, and when its wait reached its limit or its run ended. While a run works, its question is kept and nobody is reminded. A question a run asked again is reminded about once, at its newest message. When the record cannot be read, the check reminds nobody and forgets nothing.
- When Slack cannot look a person up for now, such as on a rate limit or an outage, the message waits and is tried again later, so it tags them once Slack answers. Only a person Slack has no account for, or a lookup Slack refuses for good, is named instead of tagged.
- Tagging the people who can act on a run's question is not yet built: a run does not record who may answer.
- Text from someone outside `domains` is passed on as untrusted, and never starts a code change.

### Ask EDGAR for work

Mention EDGAR in a channel it is in, or send it a direct message, with a question or with what you want done:

```text
@EDGAR Which runs failed today?
@EDGAR In the playground, the health check should also report the uptime in seconds.
```

- EDGAR answers "On it." in the thread, then asks your message in its web app's Chat as you, in your Chat thread.
- A question is answered in the Slack thread from what EDGAR's records hold, as Chat answers it. When `edgard` has `EDGAR_WEB_URL` set, the answer ends with "Continue in EDGAR:" and a link to that Chat thread. See [Environment variables](../reference/environment.md#edgard).
- Reading your message is part of that answer, so its cost counts toward the answer's run. `[limits] chat_answer_usd` caps it when the workspace sets it.
- When your message asks for work rather than a question, EDGAR files a card with your words, assigned to itself. It uses the first tracker it reads cards from that can file cards: today Linear, in the first team of its `teams` option. Then it answers "Filed ENG-12 and assigned it to myself - follow it there:" with the card's link. With no tracker that files cards, EDGAR says so instead.
- The card says who asked, and the pull request's message names them. That tracker's feeder takes the card on its next poll and starts its run, as for any card assigned to EDGAR.
- The message keys its answer and its card, so a message Slack delivers twice is answered once and files one card.
- The answer is posted from EDGAR's outbox in the same step that stores it. A worker that restarts still posts it, and a post Slack refuses is tried again later. A filing the tracker cannot take for now, such as on a dropped connection, is tried again the same way and files the same card. Only a filing that is given up answers "I could not file that as a card".
- Every reply is posted as plain text, so words in EDGAR's records can never make it mention someone, notify a channel or show a link under other words.
- A mention inside a thread works the same way, in any thread, and EDGAR answers in that thread. Each mention is its own ask, so two asks in one thread get two answers. A mention under an open question is its answer instead.
- Only a colleague may ask: someone whose Slack address is at one of `domains`. Anyone else gets "Sorry - I only answer colleagues in this workspace." and nothing is asked. A colleague must also be an operator or admin of EDGAR, and must have signed in to the web app once. Otherwise EDGAR says so in the thread.

### Direct messages for one person

A person who links their Slack account in Settings › Notifications, or with `edgar account notifications chat link`, gets their own notices as direct messages from the EDGAR app. EDGAR finds their account with `users.lookupByEmail` on the address they signed in with, and on no other, so nobody can link someone else's account. When Slack knows a person by another address, an admin links it with `edgar members chat`. It sends them one direct message to confirm the link, and keeps only the account's user id and handle, once Slack took that message. Each link is in the audit log.

A review done replies in a thread of the `requests` channel: under its pull request's latest announcement in the `requests` channel, or, for a pull request EDGAR never announced, such as a person's own, under its earliest review done there. When there is none, it is posted on its own in the `requests` channel, and later review dones of that pull request reply under it. While the announcement waits to post, the review done waits for it through all but its last attempt, about 20 to 40 minutes, then posts without it; when the announcement failed for good, it does not wait. When the announcement's message was deleted, the review done is posted on its own, and later review dones reply under that post instead. The person who asked for the run also gets it, as a direct message when they linked their Slack account and hear finished runs in chat, and by email otherwise; see [Who hears a notice](../concepts/workflows.md#who-hears-a-notice).

A pull request ready for review goes to the `requests` channel and, as a direct message, to the person who asked for the run when they hear finished runs in chat. A question and a card only a person can resolve go to the `questions` channel, also for a run someone asked for. A `pr.review` question goes only to the pull request's author, as a direct message, with its buttons and updates in that message's thread, and a reply typed in the thread is heard as the answer. It is never posted in a channel: when the author linked no Slack account, left, turned that notice off, or Slack refuses the message for good, it reaches nobody and the pull request's own review says what is asked.

A direct message whose answer from Slack was lost is sent again on the retry.

## Before you start

- A Slack workspace where you may install apps.
- The app manifest in this repository, `extensions/slack/slack-app.json`. It asks for these bot scopes: `app_mentions:read`, `channels:history`, `chat:write`, `groups:history`, `im:history`, `im:read`, `im:write`, `metadata.message:read`, `users:read` and `users:read.email`. It turns on Socket Mode and interactivity.
- An app-level token with the `connections:write` scope, for listening.
- Slack's own steps to create an app are on its [app settings page](https://api.slack.com/apps).

## Set it up

1. On Slack's [app settings page](https://api.slack.com/apps), choose **Create New App**, then **From an app manifest**. Paste `extensions/slack/slack-app.json` from this repository.
2. Install the app to your Slack workspace. Copy the **Bot User OAuth Token** (it starts with `xoxb-`) into `SLACK_BOT_TOKEN`.
3. Under **Basic Information**, create an **App-Level Token** with the `connections:write` scope. Copy it (it starts with `xapp-`) into `SLACK_APP_TOKEN`.
4. Invite the bot to each channel it posts in, such as with `/invite @Edgar`.
5. Put the channel ids (the `C...` part of a channel link) in the options, and mount it in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { slack } from '@edgar/extension-slack';

   export default defineConfig({
     extensions: [
       slack({ requests: 'C0123456789', questions: 'C0123456789', domains: ['example.com'] }),
     ],
   });
   ```

6. Set the tokens in the workspace `.env`:

   ```text
   SLACK_BOT_TOKEN=xoxb-...
   SLACK_APP_TOKEN=xapp-...
   ```

7. Run `edgar doctor <workspace>`.

Every mount with a notifier posts every notice. Only the first one, in mount order, posts a question's updates into its thread. No project file lines are needed.

## Options

| Option          | Type            | Default | Allowed values         | What it does                                    |
| --------------- | --------------- | ------- | ---------------------- | ----------------------------------------------- |
| `requests`      | string          | none    | a channel id           | Where pull requests ready for review go.        |
| `questions`     | string          | none    | a channel id           | Where questions, approvals and other asks go.   |
| `domains`       | list of strings | `[]`    | up to 50 email domains | The email domains of your team.                 |
| `reminderHours` | integer         | `8`     | 1 to 168               | Hours an open question waits before a reminder. |

- A channel id starts with `C` or `G`. Set both: a mount without one still loads, but a notice for a channel you left unset fails with `error_slack_channel_unset` and reaches nobody, and `edgar doctor` warns about it.
- The `questions` channel gets questions, approvals and cards only a person can resolve. A `pr.review` question goes to the pull request's author instead, as in [Direct messages for one person](#direct-messages-for-one-person).
- Everyone whose email domain is not in `domains` is outside the team. With none, everyone is outside.

## Environment variables

| Variable          | Required | What it is                                           |
| ----------------- | -------- | ---------------------------------------------------- |
| `SLACK_BOT_TOKEN` | yes      | The bot token. It starts with `xoxb-`. Secret.       |
| `SLACK_APP_TOKEN` | no       | The app-level token. It starts with `xapp-`. Secret. |

Without `SLACK_APP_TOKEN`, EDGAR posts but does not hear answers or asks, and sends no reminders.

`SLACK_APP_TOKEN` must belong to a Slack app that no other EDGAR install connects with. Socket Mode splits events across every connection of one app, so another install would hear some of the answers.

A mount can rename each variable with its second argument, as in [Extensions](../concepts/extensions.md#mounting).

## Hosts it reaches

| Host          | Why                                                          |
| ------------- | ------------------------------------------------------------ |
| `slack.com`   | The Web API: posts, lookups and reads.                       |
| `*.slack.com` | Any single name under it, such as the Socket Mode websocket. |

Calls go over https and wss only, and the extension never follows a redirect.

## What it writes back

- Posts in the `requests` and `questions` channels, and replies in their threads.
- Reminders under open questions.
- Direct messages to a person who linked their Slack account, and to a person who asked EDGAR in a direct message.

## Limits

- An event Slack sends again, such as after a reconnect, is handled once: EDGAR remembers the last 1,000 events it heard.
- A question shows at most five answer buttons.
- When Slack drops the connection, EDGAR connects again, waiting longer after each failure, from one second up to five minutes.
- If listening stops anyway, for example because Slack refuses the app token, EDGAR listens again on its own. It waits 5 seconds, then twice as long after each stop in a row, up to 10 minutes. An outage that heals on its own sends no notice: the logs record it, and the worker's health check warns while it lasts, without failing.
- Each event Slack sends is logged by its type and event type, such as `app_mention`, and each event EDGAR handles by its kind and outcome. The text is never logged.
- Not yet built: deciding an approval from Slack, saying in the thread that an answer failed (the failure shows in Chat), reading a thread's earlier messages with a mention in it, and editing an answered question in place. EDGAR reads only the mention's own words, so write the whole ask in the mention.

## Errors

| Code                              | When                                                      | Fix                                                               |
| --------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------- |
| `error_slack_unauthenticated`     | Slack refused the bot token.                              | Reinstall the app and copy the token again.                       |
| `error_slack_denied`              | Slack does not let the bot run the call.                  | Invite the bot, and check the channel and the app's scopes.       |
| `error_slack_not_found`           | Slack found no such channel or message.                   | Use the channel id, not its name, and check it exists.            |
| `error_slack_invalid`             | Slack refused a message as invalid.                       | Report it with the logged cause.                                  |
| `error_slack_rate_limited`        | Slack limits the app until a time it names.               | Wait. EDGAR tries again on its own.                               |
| `error_slack_unavailable`         | Slack did not answer.                                     | Wait. EDGAR tries again.                                          |
| `error_slack_redirected`          | Slack answered with a redirect.                           | Check that no proxy redirects calls to Slack.                     |
| `error_slack_fetch_refused`       | EDGAR refused a URL that is not a declared host.          | Report it. This is a bug in the extension.                        |
| `error_slack_bad_answer`          | Slack's answer could not be read.                         | Report it with the logged cause.                                  |
| `error_slack_unexpected`          | Slack answered with a code EDGAR does not classify.       | Report it with the logged cause.                                  |
| `error_slack_thread_invalid`      | An update names a thread no Slack post returned.          | Report it.                                                        |
| `error_slack_channel_unset`       | The notice's channel option is not set.                   | Set `requests` or `questions`, as the message names.              |
| `error_slack_nobody_to_ask`       | Slack knows nobody to ask a question again in its thread. | Nothing: put the question to the channel as a new one.            |
| `error_slack_ask_unrecorded`      | A post went out, but its open ask was not recorded.       | Nothing: EDGAR finds the post and records it then.                |
| `error_slack_reminders_unchecked` | EDGAR could not check the open asks for reminders.        | Report it if it lasts. EDGAR tries again at the next check.       |
| `error_slack_app_token_unset`     | `SLACK_APP_TOKEN` is not set, so EDGAR cannot listen.     | Set an app-level token with `connections:write`.                  |
| `error_slack_readback_incomplete` | Too many messages arrived to read a post back.            | Look in the channel by hand, and settle the notice in the outbox. |

Every code is in [Error codes](../reference/errors.md#slack-extension).

## Troubleshooting

| You see                                               | What to do                                                                                                     |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Nothing is posted                                     | Invite the bot to the channel, and check the channel ids are set.                                              |
| Buttons work but replies in a thread are not heard    | Set `SLACK_APP_TOKEN`.                                                                                         |
| Only some answers are heard                           | Another EDGAR install connects with the same app. Give each install its own app.                               |
| "Sorry - I only answer colleagues in this workspace." | Add the person's email domain to `domains`.                                                                    |
| A colleague's ask is refused                          | They must be an operator or admin of EDGAR, and have signed in to the web app once.                            |
| An ask for work is not filed                          | Mount a tracker that files cards, such as Linear with `teams` set.                                             |
| A person is named, not tagged                         | Slack has no account for their address, or refused the lookup. An admin can link it with `edgar members chat`. |
| Approve and Deny do nothing                           | Deciding approvals is not yet built.                                                                           |
