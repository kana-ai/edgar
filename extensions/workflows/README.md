# @edgar/extension-workflows

The workflows that take a card to a pull request with agent sessions: `card.to-pr`, `card.revise`, `card.answer`, `pr.review`, `window.investigate`, `window.file` and `document.write`. `edgard` registers them on every worker that runs agent sessions. You do not mount this package; a project's feeder names the workflow instead:

```toml
[[feeders]]
mount = "github"
workflow = "card.to-pr"
```

Full guide: [docs/guides/workflows.md](https://github.com/kana-ai/edgar/blob/main/docs/guides/workflows.md)
