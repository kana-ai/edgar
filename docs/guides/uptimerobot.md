# UptimeRobot

The `uptimerobot` extension turns monitors that are down into incidents. It gives two capabilities, and only reads:

- a **feeder**: one open incident per monitor, resolved when the monitor is back up;
- **logs**: the account's downtime history, for an agent to read as evidence.

## The smallest example

```ts
import { uptimerobot } from '@edgar/extension-uptimerobot';

uptimerobot();
```

## Options

| Option             | Default | Meaning                                                                                                                                                      |
| ------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `skip`             | `[]`    | Monitors never raised: a monitor id, or a text its name holds, case aside, such as `/health-deep` for a check another feeder already reports. At most 50.    |
| `downAfterSeconds` | `0`     | How long a monitor must be down before it is raised, 0 to 86400. A shorter outage is never raised; a longer one is raised on the first poll after the delay. |

```ts
uptimerobot({ skip: ['/health-deep'], downAfterSeconds: 180 });
```

## Environment

| Variable              | Required | Meaning                                                      |
| --------------------- | -------- | ------------------------------------------------------------ |
| `UPTIMEROBOT_API_KEY` | yes      | The account's read-only API key, from the integrations page. |

The extension may reach only `api.uptimerobot.com`.

## What it does

A monitor that goes down opens one work item. If it comes back up and goes down again within 60 minutes, the same work item opens again, so a flapping monitor never makes one item per blip. Back up for longer, the next outage is a new incident. The monitor's name and the reason are fenced as untrusted data. Limits and endpoints are in the package's [README](../../extensions/uptimerobot/README.md).

## Let incidents open pull requests

An incident has no human author, so by default it starts a read-only run. When the monitors watch your own services, set `trust = "team"` on the feeder in the project file:

```toml
[[feeders]]
mount = "uptimerobot"
workflow = "card.to-pr"
trust = "team"
```

Its incidents then start team runs that may open a pull request, as the log feeders' do. A person still merges. See [Configuration](../reference/configuration.md#feeders).

## When something fails

| You see                             | What to do                                                         |
| ----------------------------------- | ------------------------------------------------------------------ |
| `error_uptimerobot_unauthenticated` | The key was regenerated or mistyped. Copy the read-only key again. |
| `error_uptimerobot_denied`          | Use the account read-only key, not a monitor-specific key.         |
| `error_uptimerobot_rate_limited`    | The free plan allows 10 calls a minute. Poll less often.           |

Every code is in [Error codes](../reference/errors.md#uptimerobot-extension).
