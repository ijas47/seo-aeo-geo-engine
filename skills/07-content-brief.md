---
name: seo-content-brief
description: Turn a keyword or the next Linear seo-write ticket into a brief with outline, allowed facts, screenshot slot, and founder notes. Writer uses this next.
---

# Content brief

Build the brief before the article. Seventh-grade reading level. Only `brand.exactFacts` may be repeated. No invented prices, cities, or review scores.

## Inputs

- `--keyword` or `--ticket` (next Linear `seo-write` issue)
- Optional SERP CSV for People Also Ask
- Optional screenshot URL
- Founder notes from `geo-engine feedback --list`

## Output

Markdown under `content/briefs/<slug>.md`:

- Direct-answer H1
- Outline with answer-first H2s
- Facts you may repeat vs facts forbidden
- CTA
- Screenshot to embed

## CLI

```bash
npx geo-engine brief --keyword "how to get cited in chatgpt" --dry-run
npx geo-engine brief --ticket
npx geo-engine screenshot --url https://example.com
```

## MCP

Tool: `write_content_brief` (dry-run by default).

## Manual fallback

Write the outline on paper. First sentence answers the query. List every fact from site config. Leave a hole for one real screenshot.
