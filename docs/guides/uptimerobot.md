# UptimeRobot

The `uptimerobot` extension turns UptimeRobot monitors that are down into incidents, and fills two slots: a feeder and logs. It only reads.

## What it does

- **Feeder.** A monitor that goes down opens one incident, as a work item. When it is back up, the incident resolves.
- **Logs.** The account's downtime history, so an agent can read when a monitor went down and why, as evidence.

How incidents work:

- One open incident per monitor. A monitor that comes back up and goes down again within 60 minutes reopens the same work item, so a flapping monitor never makes one item per blip. After 60 minutes up, the next outage is a new incident.
- A skipped monitor is never raised.
- An outage younger than `downAfterSeconds` is left for a later poll, so a blip shorter than the delay never becomes a work item. A longer one is raised on the first poll after the delay.
- The monitor's name and the reason UptimeRobot gives are fenced as untrusted data.
- A read that stops at its 5-page bound, has an incident that does not parse, or has a next page whose cursor cannot be read, resolves nothing.

## Before you start

- An UptimeRobot account whose plan includes the incidents API.
- The account's **read-only** API key, from the API section of the UptimeRobot integrations page. It can call every read endpoint and nothing else. A monitor-specific key cannot list incidents. See UptimeRobot's [API documentation](https://uptimerobot.com/api/v3).

## Set it up

1. Copy the read-only API key from the UptimeRobot integrations page.
2. Put it in the workspace `.env`:

   ```text
   UPTIMEROBOT_API_KEY=<read-only key>
   ```

3. Mount it in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { uptimerobot } from '@edgar/extension-uptimerobot';

   export default defineConfig({
     extensions: [uptimerobot({ skip: ['/health-deep'], downAfterSeconds: 180 })],
   });
   ```

4. Point a feeder at the mount in the project's `edgar.toml`:

   ```toml
   [[feeders]]
   mount = "uptimerobot"
   workflow = "card.to-pr"
   ```

5. Run `edgar doctor <workspace>`.

Each item is written by the incident author `logs:uptimerobot`, as the log feeders' items are, so by default it starts a read-only run. When the monitors watch your own services, set `trust = "team"` on the feeder:

```toml
[[feeders]]
mount = "uptimerobot"
workflow = "card.to-pr"
trust = "team"
```

Its incidents then start team runs that may open a pull request. A person still merges. `trust = "team"` never lifts an item a person wrote. See [`[[feeders]]`](../reference/configuration.md#feeders).

## Options

| Option             | Type            | Default | Allowed values   | What it does                                         |
| ------------------ | --------------- | ------- | ---------------- | ---------------------------------------------------- |
| `skip`             | list of strings | `[]`    | up to 50 entries | Monitors never raised.                               |
| `downAfterSeconds` | integer         | `0`     | 0 to 86400       | How long a monitor must be down before it is raised. |

Each `skip` entry is a monitor id, or a text its name holds, case aside, up to 200 characters. For example, `/health-deep` for a check another feeder already reports.

## Environment variables

| Variable              | Required | What it is                               |
| --------------------- | -------- | ---------------------------------------- |
| `UPTIMEROBOT_API_KEY` | yes      | The account's read-only API key. Secret. |

EDGAR sends the key as a bearer token to the version 3 API. It never appears in errors or logs.

A mount can rename each variable with its second argument, as in [Extensions](../concepts/extensions.md#mounting).

## Hosts it reaches

| Host                  | Why                               |
| --------------------- | --------------------------------- |
| `api.uptimerobot.com` | The version 3 API, for incidents. |

It uses these calls:

- `GET /v3/incidents?status=open&type=Downtime&limit=200`, for the feeder.
- `GET /v3/incidents?type=Downtime&started_after=...&started_before=...&cursor=...`, for the logs.

The next page comes from the `cursor` of `nextLink`. EDGAR never follows the link itself, nor any redirect.

## Limits

- The feed position follows at most 40 monitors at once. A monitor past that bound is not raised, and a warning is logged.
- A poll reads at most 5 pages of 200 incidents.
- Each answer is cut at 8 MiB, or at the byte budget of a log read. Each call waits at most 15 seconds.
- The free plan allows 10 calls a minute. A rate limit's `Retry-After` holds every call until it passes.

## Errors

| Code                                | When                                                         | Fix                                                             |
| ----------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------- |
| `error_uptimerobot_unauthenticated` | UptimeRobot refused the API key.                             | Copy the read-only key again; a new key replaces the old.       |
| `error_uptimerobot_denied`          | The key may not run the call.                                | Use the account read-only key, on a plan with incidents.        |
| `error_uptimerobot_rate_limited`    | UptimeRobot limits the key until a time it names.            | Wait. Poll less often if this repeats.                          |
| `error_uptimerobot_invalid`         | UptimeRobot refused the request as invalid.                  | Report it with the logged cause.                                |
| `error_uptimerobot_not_found`       | UptimeRobot found nothing for the call.                      | Check the key belongs to the account you expect.                |
| `error_uptimerobot_unavailable`     | UptimeRobot did not answer.                                  | Wait. The feed tries again.                                     |
| `error_uptimerobot_redirected`      | UptimeRobot answered with a redirect.                        | Check that no proxy redirects calls to UptimeRobot.             |
| `error_uptimerobot_fetch_refused`   | EDGAR refused a URL that is not a declared host.             | Report it. This is a bug in the extension.                      |
| `error_uptimerobot_bad_answer`      | UptimeRobot's answer could not be read.                      | Report it with the logged cause.                                |
| `error_uptimerobot_unexpected`      | UptimeRobot answered with something EDGAR does not classify. | Report it with the logged cause.                                |
| `error_uptimerobot_cursor_invalid`  | A log read's cursor cannot be read.                          | Read again without a cursor; the read starts from the last day. |

Every code is in [Error codes](../reference/errors.md#uptimerobot-extension).

## Troubleshooting

| You see                                 | What to do                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------ |
| A short outage never became an incident | It was shorter than `downAfterSeconds`.                                        |
| A down monitor is never raised          | Check `skip`, and the log for a warning that more than 40 monitors are down.   |
| A flapping monitor reopens one item     | That is by design: it stays one incident while it goes down within 60 minutes. |
| Incidents start read-only runs          | Set `trust = "team"` on the feeder.                                            |
