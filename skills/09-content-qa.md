---
name: seo-content-qa
description: Fail a draft that is above 7th-grade reading level, uses AI slop, invents claims, or is missing H1/H2, image, CTA, or brand. Rewrite until it passes. Do not publish a failing draft.
---

# Content QA

Every draft must pass before publish.

## Checks

| Check | Fail if |
| --- | --- |
| Reading grade | Flesch-Kincaid > `guardrails.maxReadingGrade` (default 7) |
| Slop | em dash, delve, leverage, robust, unlock, in this article, … |
| SEO | Missing H1 or H2 |
| Claims | `$` amounts not in `exactFacts` |
| Image | No markdown image / `<img>` |
| CTA | No talk to us / get started / open a PR |
| Brand | Brand name or host missing |
| Length | Under 300 words |

## CLI

```bash
npx geo-engine qa --file content/draft.md
npx geo-engine qa --file content/draft.md --json
```

On fail, rewrite (max 3 in the article pipeline) then QA again.

## MCP

Tool: `qa_content`.

## Manual fallback

Read the draft aloud. Cut any sentence over 18 words. Delete filler. Confirm every number is in site config. Add one screenshot with alt text and one CTA.
