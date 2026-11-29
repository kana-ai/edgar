# Slack

The `slack` extension lets EDGAR talk with people in Slack. It gives two capabilities:

- a **notifier** that posts pull requests ready for review, reviews done, questions and approvals;
- a **channel** that hears answers: a button, a reply in the thread, or a direct message.

It listens with Socket Mode, so EDGAR needs no public URL.

> **Partly built.** Today `edgard` uses the notifier: it posts notices. It does not start the channel yet, so answers given in Slack do not reach EDGAR. Answer with `edgar answer` or the web console instead.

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
- When a run that already posted fails, runs out of time or is parked by EDGAR, it says so once in that run's latest thread. A run that never posted opens no new thread.
- When a member answers a question, from Slack, the web app or a comment on the card, the run's latest thread says "Answered by <name>. Picking it back up." once. An answer from someone who is not a member names nobody.
- Text from someone outside `domains` is passed on as untrusted, and never starts a code change.
- When Slack drops the connection, EDGAR connects again, waiting longer after each failure, from one second up to five minutes.

Not done yet: replying in a direct message, hearing a mention inside a thread EDGAR did not start, and editing an answered question in place.

## When something fails

| You see                       | What to do                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| `error_slack_channel_unset`   | Set the `requests` or `questions` option the message names.                            |
| `error_slack_app_token_unset` | Set `SLACK_APP_TOKEN` so EDGAR can hear answers.                                       |
| `error_slack_not_found`       | Invite the bot to the channel, and check the channel id.                               |
| `error_slack_unauthenticated` | The bot token is wrong or the app was uninstalled. Reinstall and copy the token again. |

Every code is in [Error codes](../reference/errors.md#slack-extension). `extensions/slack/README.md` has more detail.
