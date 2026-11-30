# @edgar/extension-uptimerobot

Turns UptimeRobot monitors that are down into incidents. It fills two slots, and only reads:

- a **feeder**: a monitor that goes down opens one incident; when it is back up, the incident resolves;
- **logs**: the account's downtime history, so an agent can read when a monitor went down and why.

## Token

Use the account's **read-only** API key, from the API section of the UptimeRobot integrations page. It can call every read endpoint and nothing else. A monitor-specific key cannot list incidents.

Put it in `UPTIMEROBOT_API_KEY`. Edgar sends it as a bearer token to the version 3 API, and it never appears in errors or logs.

## Options

```ts
uptimerobot({ skip: ['/health-deep'], downAfterSeconds: 180 });
```

- `skip`: monitors never raised, each a monitor id or a text its name holds, case aside. At most 50. Defaults to none.
- `downAfterSeconds`: how long a monitor must be down before it is raised, 0 to 86400. Defaults to 0.

## Variables

| Variable              | Required | Meaning                          |
| --------------------- | -------- | -------------------------------- |
| `UPTIMEROBOT_API_KEY` | yes      | The account's read-only API key. |

A mount can read it under another name, as `{ environment: { UPTIMEROBOT_API_KEY: 'STATUS_UPTIMEROBOT_KEY' } }`.

## Hosts

It calls `api.uptimerobot.com` only.

## Endpoints

From the version 3 API reference at uptimerobot.com/api/v3:

- `GET /v3/incidents?status=open&type=Downtime&limit=200` for the feeder.
- `GET /v3/incidents?type=Downtime&started_after=...&started_before=...&cursor=...` for the logs.

The next page comes from the `cursor` of `nextLink`. Edgar never follows the link itself.

## Incidents

- A skipped monitor is never raised. An outage younger than `downAfterSeconds` is left for a later poll, so a blip shorter than the delay never becomes a work item.
- One open incident per monitor. A monitor that comes back up and goes down again within 60 minutes reopens the same work item, so a flapping monitor never makes one item per blip.
- After 60 minutes up, the next outage is a new incident.
- Each item is written by the incident author (`logs:uptimerobot`), as the log feeders' items are. By default it starts a read-only run. Set `trust = "team"` on the feeder in the project file to let its incidents open pull requests; it never lifts an item a person wrote.
- The monitor's name and the reason UptimeRobot gives are fenced as untrusted data.
- A read that stops at its 5 page bound, has an incident that does not parse, or has a next page whose cursor cannot be read, resolves nothing.

## Limits

- The position follows at most 40 monitors at once. A monitor past that bound is not raised, and a warning is logged.
- Each answer is cut at 8 MiB, or at the byte budget of a log read.
- The free plan allows 10 calls a minute. A rate limit's `Retry-After` holds every call until it passes.
