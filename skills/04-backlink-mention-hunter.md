---
name: backlink-mention-hunter
description: Research-first, verify-first off-page workflow. Ingest listicle gaps, unlinked brand mentions, and dead competitor backlinks; fetch each URL live; discard dead/spam/already-linked pages; export a manual outreach queue. Never send bulk email.
---

# Backlink and mention hunter

Outreach happens only after a live HTTP 200, a real gap, and a founder review. This skill does **not** send email, spin PBNs, or blast templates.

## Candidate sources

1. **Listicle gaps** — third-party URLs from `ai-check` where competitors appear and the brand does not
2. **Unlinked mentions** — pages that name the brand with no href to the canonical URL
3. **Broken competitor backlinks** — URLs from a competitor backlink export that may be dead; keep them only if they are live again and still missing our brand

## Live verification (required)

Fetch the URL (raw HTML, no JS):

- HTTP 200 or discard as `dead`
- Brand/domain already linked → discard as `already-linked`
- Spam/PBN/"buy backlinks" → discard as `spammy`
- Record title, author/editor, context paragraph, outbound `rel` (`dofollow` / `nofollow` / `ugc` / `sponsored`)

## Pitch rules

- One URL, one pitch, quoting the exact section that has the gap
- Reference the competitors already cited and the `exactFacts` row we fill (daily 1+1 cap, MIT license, verify-first outreach)
- Sign with the real founder name from site config
- Queue goes to `data/verified-backlink-queue.json` and `.csv` for **manual** send

## Workflow

1. Ingest `--input` (visibility report, candidate JSON, or URL CSV).
2. Verify each URL live. Cap with `--max-pages`.
3. Export the queue. Stop. A human sends anything.

## CLI

```bash
npx geo-engine backlinks --input examples/backlink-candidates.json --dry-run
npx geo-engine backlinks --input data/ai-visibility.json --dry-run
npx geo-engine backlinks --input examples/backlink-candidates.json
npx geo-engine backlinks --from-visibility data/ai-visibility.json --unlinked examples/unlinked-mentions.csv --broken examples/broken-competitor-backlinks.csv
```

`--dry-run` still fetches live; it skips writing `data/`.

## MCP

Tool: `verify_backlink_targets`

```json
{
  "input": "examples/backlink-candidates.json",
  "dryRun": true
}
```

MCP defaults to dry-run and never sends mail.

## Manual fallback

1. Collect URLs from AI roundups, mention alerts, and competitor backlink exports.
2. Open each URL. If it 404s, skip. If it already links the brand, skip. If it is a paid-post farm, skip.
3. Note title, author, the paragraph that should mention us, and whether competitor links are dofollow.
4. Write a short note to that author quoting that paragraph. Send it yourself from the founder inbox. No CC blast, no "I noticed your resource page" mail-merge.
