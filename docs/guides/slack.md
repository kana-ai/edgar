# Slack

The `slack` extension lets EDGAR talk with people in Slack. It gives two capabilities:

- a **notifier** that posts pull requests ready for review, reviews done, questions and approvals;
- a **channel** that hears answers (a button, a reply in the thread, or a direct message) and asks for work (a mention or a direct message).

It listens with Socket Mode, so EDGAR needs no public URL.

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

- A question has one button per answer, at most five, with the recommended answer marked. Any other answer goes in the thread.
- An approval has **Approve** and **Deny** buttons, tied to one version of what is approved.
- It tags the people who can act on a question.
- Every message and thread reply ends with one line: `EDGAR`, each open pull request of the run that the message does not already list, and a link to the run's page. A question also lists the run's open pull requests under it, and links "answer in EDGAR's web app" to the run's page. The run's page is linked only when `edgard` has `EDGAR_WEB_URL` set ([Environment variables](../reference/environment.md#edgard)).
- A pull request ready for review starts with "On behalf of @person" when a person asked for the card: whoever assigned it to EDGAR, or asked EDGAR in a comment to take it, else its author; for a card EDGAR filed from Slack, the colleague who asked. It tags them when Slack knows their address, and names them otherwise. The card comment does not repeat it.
- When a run that already posted fails, runs out of time or is parked by EDGAR, it says so once in that run's latest thread. A run that never posted opens no new thread.
- When a member answers a question, from Slack, the web app or a comment on the card, the run's latest thread says "Answered by <name>. Picking it back up." once. An answer from someone who is not a member names nobody.
- Text from someone outside `domains` is passed on as untrusted, and never starts a code change.
- When Slack drops the connection, EDGAR connects again, waiting longer after each failure, from one second up to five minutes.
- Each event Slack sends is logged by its type and event type, such as `app_mention`, and each event EDGAR handles by its kind and outcome. The text is never logged.

## Ask EDGAR for work

Mention EDGAR in a channel it is in, or send it a direct message, with what you want done:

```text
@EDGAR In the playground, the health check should also report the uptime in seconds.
```

EDGAR answers in the thread with "On it.", files a card with your words, assigned to itself, in the first team of the first tracker it reads cards from that can file cards (today Linear, in the first team of its `teams` option), and then answers "Filed ENG-12 and assigned it to myself - follow it there:" with the card's link. The card says who asked, and the pull request's message names them. That tracker's feeder takes the card on its next poll and starts its run, as for any card assigned to EDGAR. The card is keyed by the message, so a message Slack delivers twice files one card.

A mention inside a thread works the same way, in any thread, and EDGAR answers in that thread. Each mention files its own card, so two asks in one thread file two cards. EDGAR reads only the mention's words, not the thread's earlier messages, so write the whole ask in the mention. A mention under an open question is its answer instead.

Only a colleague may ask: someone whose Slack address is at one of `domains`. Anyone else gets "Sorry - I only answer colleagues in this workspace." and nothing is filed.

Every ask is filed as work today. A run's triage declines a card that asks for nothing to change, and says why on the card. Answering a question in the thread instead is not built yet.

Not done yet: answering a question in the thread, reading a thread's earlier messages with a mention in it, and editing an answered question in place.

## When something fails

| You see                       | What to do                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| `error_slack_channel_unset`   | Set the `requests` or `questions` option the message names.                            |
| `error_slack_app_token_unset` | Set `SLACK_APP_TOKEN` so EDGAR can hear answers.                                       |
| `error_slack_not_found`       | Invite the bot to the channel, and check the channel id.                               |
| `error_slack_unauthenticated` | The bot token is wrong or the app was uninstalled. Reinstall and copy the token again. |

Every code is in [Error codes](../reference/errors.md#slack-extension). `extensions/slack/README.md` has more detail.
