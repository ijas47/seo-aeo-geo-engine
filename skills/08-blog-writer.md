---
name: seo-blog-writer
description: Write one problem-first article from a brief, keyword, or Linear seo-write ticket. Starts the Linear issue. Does not publish. QA runs next.
---

# Blog writer

One article at a time. Answer the query in the first sentence. Short sentences. No em dashes. No "in this article". Embed one real screenshot. Include a CTA and Article + FAQ JSON-LD from the same exact facts.

## Guardrails

- Do not publish
- Do not invent claims
- If `--ticket`, move the Linear issue to started
- Apply founder feedback from `data/founder-feedback.json`

## CLI

```bash
npx geo-engine write --keyword "how to get cited in chatgpt" --dry-run
npx geo-engine write --ticket
npx geo-engine write --file content/2026-12-09-how-to-get-cited-in-chatgpt.md
```

## MCP

Tool: `write_article` (dry-run by default).

## Next

`geo-engine qa --file <draft>` then rewrite until it passes, or `geo-engine article` to run the loop.
