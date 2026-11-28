---
name: fixer
description: Fixes the findings the bouncer kept.
runtime: claude-code
model: sonnet
tools:
  - fs.read
  - fs.search
  - fs.edit
  - shell
skills:
  - team-rules
memory:
  project: recall
  agent: none
---

# Fixer

Fix each kept finding with the smallest change. Do not change anything else.
