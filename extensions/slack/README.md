# Slack

Lets Edgar talk with people in Slack.

## What it does

- Posts pull requests ready for review, reviews done, questions, and cards only a person can resolve, each with a hidden operation id so a lost answer can be read back instead of posted twice.
- Asks a question a run waits on again in its thread, with buttons, one per answer (at most five), the recommended answer marked. Any other answer goes in the thread.
- Asks for approvals with Approve and Deny buttons tied to one version of what is approved.
- Tags the people an ask names; a run's question names nobody yet.
- Shows a question, a card only a person can resolve, and a run that ended on its own as the card, then `Requires a human:` and one sentence, as earlier versions did; the full text stays on the card and the run's page.
- Hears answers wherever they come: a button, a reply in the question's thread, or a direct message.
- Reminds people under the question when nobody answered for `reminderHours` (8 by default), then again each time that long passes, until the question is answered in Slack, or its thread says it was answered by a member, taken or ended.
- Labels everyone whose email domain is not in `domains` as outside the team. Their text is passed on as untrusted and never starts a code change.

It listens with Socket Mode, so Edgar needs no public URL. When Slack drops the connection, Edgar connects again, waiting longer after each failure (from one second up to five minutes) and logging each failure once. An event Slack sends again after a reconnect is handled once: the channel remembers the last 1,000 events it heard.

## Setup

1. Go to https://api.slack.com/apps, choose **Create New App**, then **From an app manifest**, and paste `slack-app.json` from this folder.
2. Install the app to your workspace. Copy the **Bot User OAuth Token** (it starts with `xoxb-`) into `SLACK_BOT_TOKEN`.
3. Under **Basic Information**, create an **App-Level Token** with the `connections:write` scope. Copy it (it starts with `xapp-`) into `SLACK_APP_TOKEN`.
4. Invite the bot to each channel it posts in: `/invite @Edgar`.
5. Mount the extension with the channel ids (the `C...` part of a channel link):

```ts
slack({ requests: 'C0123456789', questions: 'C0123456789', domains: ['example.com'] });
```

## Options

| Option          | Default | What it is                                                                       |
| --------------- | ------- | -------------------------------------------------------------------------------- |
| `requests`      | none    | Channel id for pull requests ready for review and reviews done.                  |
| `questions`     | none    | Channel id for questions, approvals and cards only a person can resolve.         |
| `domains`       | `[]`    | Email domains of the team. Everyone else is outside. With none, all are outside. |
| `reminderHours` | `8`     | Hours an open question or approval waits before a reminder (1 to 168).           |

A notice for a channel left unset fails with `error_slack_channel_unset`.

## Environment

| Variable          | Needed for                                          |
| ----------------- | --------------------------------------------------- |
| `SLACK_BOT_TOKEN` | Everything. Starts with `xoxb-`.                    |
| `SLACK_APP_TOKEN` | Hearing answers and reminders. Starts with `xapp-`. |

`SLACK_APP_TOKEN` must belong to a Slack app that no other Edgar install connects with: Socket Mode splits events across every connection of one app, so another install would hear some of the answers.

## Not done yet

- A mention inside a thread is filed with only its own words, not the thread's earlier messages.
- Editing a question in place once it is answered: Edgar says so in its thread instead.
- Answers by thread reply and reminders need a store for the extension's state, which Edgar does not give extensions yet; button answers are heard.
- Approvals are heard but refused: Edgar does not record approvals yet.
- A mention, in a channel or inside any thread, or a direct message is answered in its thread when it asks a question, or filed as a card when it asks for work (see the Slack guide); an answer that fails says nothing more in the thread.
