---
name: seo-pitch-tracker
description: Track backlink pitches and results (draft, ready, sent, replied, linked, skipped). Count recovered vs new referring domains separately. Never send email from this skill.
---

# Pitch and result tracker

Store lives at `data/pitch-tracker.json` and `.csv` (gitignored).

Statuses: `draft` → `ready` → `sent` → `replied` | `linked` | `skipped`.

Record the live URL when the link lands. Recovered own-link repairs set `recovered: true` and do not count as new referring domains.

## CLI

```bash
npx geo-engine pitches
npx geo-engine pitches --id pitch-123 --status sent --result "Emailed editor"
npx geo-engine pitches --id pitch-123 --status linked --live-link https://example.com/roundup
```

## MCP

Tool: `pitch_tracker`.

## Never

- Auto-send
- Mark `linked` without a live HTTP 200 URL
- Mix recovered redirects into new-link totals
