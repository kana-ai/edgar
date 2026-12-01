# @edgar/ui

The design system of the web console: React components, whole screens and the theme. `@edgar/web` uses it. Icons come from Hugeicons only.

## What it exports

It has no root entry. Import each part by its path:

- `@edgar/ui/button`: `Button` and `Kbd`.
- `@edgar/ui/data-display`: `BarChart`, `BudgetMeter`, `ChecksList` and more.
- `@edgar/ui/feedback`: `Notice`, `StatePage`, `Toaster` and `createToastStore`.
- `@edgar/ui/field`: `Field`, `Input` and `CodeEditor`.
- `@edgar/ui/icon`: `Icon` and the Hugeicons the console uses.
- `@edgar/ui/navigation`: `Sidebar`, `CommandMenu` and `Pagination`.
- `@edgar/ui/screens`: the console's screens, such as runs, a run, chat, settings and usage.
- `@edgar/ui/shell`, `@edgar/ui/surfaces` and `@edgar/ui/timeline`: `AppShell`, `Dialog`, `DetailPanel`, `RunTimeline` and more.
- `@edgar/ui/styling`: `cn`. `@edgar/ui/styles.css`: the theme.

## Depends on

- Uses no other `@edgar/*` package, only `@edgar/typescript-config` for its TypeScript settings.
- Used by `@edgar/web`. `@edgar/contracts` uses it in a test only.

## Errors

None.

## Test it

```bash
bun run --cwd packages/ui test
bun run --cwd packages/ui check
```

## Read more

- [`@edgar/web`](../../apps/web/README.md)
- [Self-hosting: the web console](../../docs/operating/self-hosting.md#7-the-web-console)
