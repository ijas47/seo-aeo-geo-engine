---
name: seo-founder-feedback
description: Capture founder notes so the next brief and article apply them. Closed loop: write, QA, publish, then store what to change next time.
---

# Founder feedback

After a draft ships (or is rejected), store what to change. Briefs and the writer prepend recent notes.

## CLI

```bash
npx geo-engine feedback --note "Stop opening with a definition. Answer the query in sentence one."
npx geo-engine feedback --list
```

Notes persist in `data/founder-feedback.json` (gitignored).

## MCP

Tool: `founder_feedback`.

## Linear

`geo-engine linear list|next|start|complete` for the SEO board (`seo-write`, `seo-improve`, `seo-backlink`, `seo-review`).
