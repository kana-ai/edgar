# Workflows

The workflows that take a card to a pull request, with agent sessions:

- `card.to-pr`: triage, plan, implement, verify, review, open the pull request, watch CI and the merge.
- `card.revise`: change an open pull request after a review comment, push, and reply.
- `card.answer`: answer a question on a card or a pull request.
- `window.investigate`: read a window of logs and incidents, and file what it finds as cards.

A worker loads them only when it has the session variables. See [Workflows](../../docs/concepts/workflows.md).
