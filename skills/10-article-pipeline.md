---
name: seo-article-pipeline
description: Write → QA (max 3 rewrites) → publish if QA passes and autoPublish is true, then mark Linear Done. MCP and CLI default to dry-run. Never send email.
---

# Article pipeline

This is the write → QA → auto-post loop.

1. Write (keyword, file, or next Linear `seo-write` ticket).
2. QA. If it fails, rewrite. Stop after 3 attempts.
3. If QA passes and `guardrails.autoPublish` is true (or `--force`), copy to `content/published` and POST `PUBLISH_WEBHOOK_URL`.
4. Mark the Linear issue Done.

`requireQaBeforePublish` defaults to true. Example config keeps `autoPublish: false` so a human still merges. Set it true plus `AUTO_PUBLISH=true` in GitHub Actions to post after QA.

## CLI

```bash
npx geo-engine article --keyword "how to get cited in chatgpt" --dry-run
npx geo-engine article --ticket --dry-run
npx geo-engine publish --file content/draft.md --dry-run
npx geo-engine linear complete --id ISSUE_ID
```

## MCP

Tool: `run_article_pipeline` (dry-run by default).

## Never

- Publish a failing QA draft
- Merge the daily-loop PR from this skill
- Send outreach email
