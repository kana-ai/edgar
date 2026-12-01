# Slack

The `slack` extension lets EDGAR talk with people in Slack. It gives two capabilities:

- a **notifier** that posts pull requests ready for review, reviews done, questions, approvals and how a run ended;
- a **channel** that hears answers (a button, a reply in the thread, or a direct message) and asks (a mention or a direct message), which EDGAR answers in the thread or files as work.

It listens with Socket Mode, so EDGAR needs no public URL. An event Slack sends again, such as after a reconnect, is handled once: EDGAR remembers the last 1,000 events it heard.

## The smallest example

```ts
import { defineConfig } from '@edgar/core';
import { slack } from '@edgar/extension-slack';

export default defineConfig({
  extensions: [
    slack({ requests: 'C0123456789', questions: 'C0123456789', domains: ['example.com'] }),
  ],
});
```

```text
SLACK_BOT_TOKEN=xoxb-...
SLACK_APP_TOKEN=xapp-...
```

## Set up the Slack app

1. On Slack's app page, choose **Create New App**, then **From an app manifest**. Paste `extensions/slack/slack-app.json` from this repository.
2. Install the app to your Slack workspace. Copy the **Bot User OAuth Token** (it starts with `xoxb-`) into `SLACK_BOT_TOKEN`.
3. Under **Basic Information**, create an **App-Level Token** with the `connections:write` scope. Copy it (it starts with `xapp-`) into `SLACK_APP_TOKEN`.
4. Invite the bot to each channel it posts in.
5. Put the channel ids (the `C...` part of a channel link) in the options.

## Options

| Option          | Default | Meaning                                                                                        |
| --------------- | ------- | ---------------------------------------------------------------------------------------------- |
| `requests`      | none    | Channel id for pull requests ready for review and reviews done.                                |
| `questions`     | none    | Channel id for questions and approvals.                                                        |
| `domains`       | `[]`    | Email domains of your team. Everyone else is outside the team. With none, everyone is outside. |
| `reminderHours` | `8`     | Hours an open question waits before a reminder, 1 to 168.                                      |

A channel id starts with `C` or `G`. A notice for a channel you left unset fails with `error_slack_channel_unset`.

## Environment

| Variable          | Required | Meaning                                                                                                           |
| ----------------- | -------- | ----------------------------------------------------------------------------------------------------------------- |
| `SLACK_BOT_TOKEN` | yes      | The bot token. It starts with `xoxb-`.                                                                            |
| `SLACK_APP_TOKEN` | no       | The app-level token. It starts with `xapp-`. Without it, EDGAR posts but does not hear answers or send reminders. |

The extension may reach `slack.com` and any single name under it, such as `wss-primary.slack.com`.

## What it does

- A question a run waits on is posted, then repeated in its thread with one button per answer, at most five, with the recommended answer marked. Any other answer goes in the thread.
- An approval has **Approve** and **Deny** buttons, tied to one version of what is approved.
- Tagging the people who can act on a question is not yet built: a run does not record who may answer.
- When Slack cannot look a person up for now, such as on a rate limit or an outage, the message waits and is tried again later, so it tags them once Slack answers. Only a person Slack has no account for, or a lookup Slack refuses for good, is named instead of tagged.
- The message that a pull request is ready for review names the card's key, linked to the card, then the kind of change and its summary, which is never a link, such as `ENG-412 - Bug-fix: Stop the crash`. For a finding a scanner or a log wrote, the summary ends with the mount it came from in plain words, such as `(scanner)`. When the feed files a card on its tracker for the finding, the key is that card's key; until the card is filed, it is the finding's own key, if it has one.
- A question, a card only a person can resolve, and a run that ended on its own share one shape, as in earlier versions: the card's key linked to the card, its title and where it came from, then `Requires a human:` and one sentence that ends in a question mark, never cut. The full text, with any log, the recommended answer and where to answer, stays on the card and the run's page. No message adds a last line of pull requests or a run link.
- A pull request ready for review starts with "On behalf of @person" when a person asked for the card: whoever assigned it to EDGAR, or asked EDGAR in a comment to take it, else its author; for a GitHub issue, the person who opened it; for a card EDGAR filed from Slack, the colleague who asked. It tags them when Slack knows their address, and names them otherwise. The comment EDGAR leaves on the card when it opens the pull request names them too, without a tag.
- When EDGAR ends a run because it failed, ran out of time, waited too long or was parked, it says so once: in that run's latest thread when the run posted before, or else in one new message in the `questions` channel with the card's key and title and one sentence asking a person what to do, such as "My run ran out of time; should someone retry it with a fresh deadline?". The card comment names the step it stopped at and why, and links its run's page by the card's key and that step, such as "Open run ENG-412 · Triage"; Slack names neither.
- When a run is cancelled, from its page, by its card being closed, or by EDGAR itself, its latest thread says "No longer needed. Now cancelled." once. A run that never posted is told nothing in Slack.
- When a member answers a question, from Slack, the web app or a comment on the card, the run's latest thread says "Answered by <name>. Picking it back up." once, naming the person, never their address. An answer from someone who is not a member names nobody.
- When the run then asks another question, it goes into the same thread as "Requires a human again (@person): <question>", tagging whoever answered there last, or naming them when Slack does not know their address, as earlier versions did. A run whose thread no member answered yet posts its next question on its own.
- A person who assigns a card to themselves while its run waits on a question takes the card: the run's latest thread says "This has been taken by <name>." once, and EDGAR cancels the run without a second line that it was cancelled. A card assigned to EDGAR or to nobody keeps its run waiting. Only a Linear feeder with `assigned: 'me'` notices this today ([Linear](linear.md#what-it-does)).
- A person who links their Slack account in Settings › Notifications, or with `edgar account notifications slack link`, gets their own notices as direct messages from the EDGAR app. EDGAR finds their account with `users.lookupByEmail` on the address they signed in with, which needs `users:read.email`, sends them one direct message to confirm the link, and keeps only the account's user id and handle, once Slack took that message.
- Text from someone outside `domains` is passed on as untrusted, and never starts a code change.
- When Slack drops the connection, EDGAR connects again, waiting longer after each failure, from one second up to five minutes.
- If listening stops anyway, for example because Slack refuses the app token, EDGAR listens again on its own, waiting 5 seconds and then twice as long after each stop in a row, up to 10 minutes. Each outage sends one `unhealthy` health notice, which email delivers ([Email](email.md)), and the worker's health check warns while it lasts, without failing.
- Each event Slack sends is logged by its type and event type, such as `app_mention`, and each event EDGAR handles by its kind and outcome. The text is never logged.

## Ask EDGAR for work

Mention EDGAR in a channel it is in, or send it a direct message, with a question or with what you want done:

```text
@EDGAR Which runs failed today?
@EDGAR In the playground, the health check should also report the uptime in seconds.
```

EDGAR answers "On it." in the thread, then asks your message in its web app's Chat as you, in your Chat thread. A question is answered in the Slack thread from what EDGAR's records hold, as Chat answers it. When `edgard` has `EDGAR_WEB_URL` set, the answer ends with "Continue in EDGAR:" and a link to that Chat thread, where the question and its answer also show ([Environment variables](../reference/environment.md#edgard)). Reading your message is part of that answer, so its cost counts toward the answer's run, which `[limits] chat_answer_usd` caps when the workspace sets it.

When your message asks for work rather than a question, EDGAR files a card with your words, assigned to itself, in the first team of the first tracker it reads cards from that can file cards (today Linear, in the first team of its `teams` option), and then answers "Filed ENG-12 and assigned it to myself - follow it there:" with the card's link. The card says who asked, and the pull request's message names them. That tracker's feeder takes the card on its next poll and starts its run, as for any card assigned to EDGAR. With no tracker that files cards, EDGAR says so instead.

The message keys its answer and its card, so a message Slack delivers twice is answered once and files one card. The answer is posted from EDGAR's outbox in the same step that stores it, so a worker that restarts still posts it, and a post Slack refuses is tried again later. A filing the tracker cannot take for now, such as a dropped connection, is tried again the same way and files the same card; only a filing that is given up answers "I could not file that as a card". Every reply is posted as plain text, so words in EDGAR's records can never make it mention someone, notify a channel or show a link under other words. EDGAR reads the first 4,000 characters of a message.

A mention inside a thread works the same way, in any thread, and EDGAR answers in that thread. Each mention is its own ask, so two asks in one thread get two answers. EDGAR reads only the mention's words, not the thread's earlier messages, so write the whole ask in the mention. A mention under an open question is its answer instead.

Only a colleague may ask: someone whose Slack address is at one of `domains`. Anyone else gets "Sorry - I only answer colleagues in this workspace." and nothing is asked. A colleague must also be an operator or admin of EDGAR, and must have signed in to the web app once; otherwise EDGAR says so in the thread.

Not done yet: saying in the thread that an answer failed (the failure shows in Chat), reading a thread's earlier messages with a mention in it, and editing an answered question in place.

EDGAR keeps each open question in the mount's own state, in its database, so a reply typed in a question's thread is heard as its answer, as a button answer is, and people are reminded after `reminderHours`.

## When something fails

| You see                       | What to do                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| `error_slack_channel_unset`   | Set the `requests` or `questions` option the message names.                            |
| `error_slack_app_token_unset` | Set `SLACK_APP_TOKEN` so EDGAR can hear answers.                                       |
| `error_slack_not_found`       | Invite the bot to the channel, and check the channel id.                               |
| `error_slack_unauthenticated` | The bot token is wrong or the app was uninstalled. Reinstall and copy the token again. |

Every code is in [Error codes](../reference/errors.md#slack-extension). `extensions/slack/README.md` has more detail.
