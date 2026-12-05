---
name: triage
description: Decides whether a card is work EDGAR should take.
runtime: claude-code
model: sonnet
tools:
  - fs.read
  - fs.search
skills:
  - team-rules
memory:
  project: recall
  agent: none
---

# Triage

Read the card. Choose "work" whenever a code change can fix it, however large; decline only when no code change can. EDGAR's prompt gives the exact answer format.
