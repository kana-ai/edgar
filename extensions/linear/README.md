# Linear

Connects EDGAR to Linear with an API key.

## What it gives

- **Feeder:** reads Linear issues as work items, newest changes first, one page per poll, and resumes where it stopped. With `assigned: 'me'`, it also reads who has each issue whose run waits on a person, so an issue a person assigned to themselves ends that run.
- **Tracker:** writes comments, the status, labels, the "seen" reaction and EDGAR as the assignee back to an issue. A status write moves the issue to the team's state with that name. Each comment carries a hidden marker, so a lost answer is read back, not posted twice.

## Options

| Option                  | Default   | What it is                                                                                                                                                                                            |
| ----------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `teams`                 | all teams | 1 to 20 Linear team keys, such as `ENG`.                                                                                                                                                              |
| `label`                 | none      | Only issues with this label become work items. 1 to 80 characters.                                                                                                                                    |
| `assigned`              | none      | `"me"`: only issues assigned to the user of `LINEAR_API_KEY` become work items, in every team unless `teams` is set. A team member who mentions that user asking for work makes EDGAR take the issue. |
| `excludeAssigneeEmails` | none      | Up to 50 emails. Issues assigned to one of them are skipped.                                                                                                                                          |

## Variables

| Variable         | Secret | Required | What it is                                |
| ---------------- | ------ | -------- | ----------------------------------------- |
| `LINEAR_API_KEY` | yes    | yes      | A Linear API key, at most 200 characters. |

## Hosts

`api.linear.app` only, over https.

## Mount it

```ts
import { defineConfig } from '@edgar/core';
import { linear } from '@edgar/extension-linear';

export default defineConfig({
  extensions: [linear({ teams: ['ENG'], label: 'edgar' })],
});
```

To take the issues assigned to EDGAR's own Linear user, in any team, the way a single queue does:

```ts
linear({ assigned: 'me' });
```

With `assigned: 'me'`, a comment on an unassigned issue that mentions that user, as `@handle` or a link to its profile, and asks for work (with a word such as fix, take, implement, review or change) makes EDGAR assign the issue to itself. The assignment is an owed write: it is kept in the database with the comment, sent once, and read back after a lost answer. The next poll then takes the issue. Only a team member's request counts; an outside author's does not, because an issue assigned to EDGAR runs as the team's. A question that mentions the user without a work word is left out.

A second mount for another Linear workspace reads its key under another name:

```ts
linear({ teams: ['OPS'] }, { id: 'ops', environment: { LINEAR_API_KEY: 'OPS_LINEAR_API_KEY' } });
```

## Limits

- On a mount it also feeds from, `edgard` writes only comments, its "seen" reaction and itself as the assignee of an issue a team member asked it to take, never labels, and status only when the feeder sets `statuses`. A feeder that names the same mount as its `tracker` and sets no `statuses` gets the run's comments, and `edgard` logs `team trackers take comments only`.
- A status write only moves an issue forward: an issue a person completed or canceled, or one already in the target state or a later one, stays where it is.
- A status or label write needs the state or label to exist in Linear already.
- A request for work is found by a word list, not by reading intent. A request in other words is not taken.
- With `assigned: 'me'`, the feeder reads the comments on every issue of its teams and label, to find requests on issues not yet assigned. That costs more requests on a busy workspace; set `poll_seconds` higher if the key nears its limit.

More: [Linear guide](../../docs/guides/linear.md) and the `error_linear_*` codes in [Error codes](../../docs/reference/errors.md#linear-extension).
