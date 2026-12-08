---
name: daily-content-and-fix
description: Run the daily 1+1 SEO/GEO loop — one problem-first article plus one decay or striking-distance fix — and stage it as a human-reviewed PR. Never auto-publish.
---

# Daily 1+1 content and fix

Use this skill once per calendar day. The cap is **1 new page** and **1 existing-page fix**. This skill stages a PR and never merges to `main`. Publishing is a separate QA-gated pipeline (`geo-engine article`).

## Guardrails

- New pages / day: `1`
- Page fixes / day: `1`
- Passage length: `40–80` words
- Reading grade: `≤ 7` (Flesch-Kincaid)
- Never merge to `main` from this skill
- Never write a brand announcement, changelog, or "we are excited" post
- If `seo-loop/YYYY-MM-DD` already exists, stop (daily cap already used)

## Inputs

- `config/site.config.json` (copy from `config/site.config.example.json`)
- Optional GSC Performance CSV or API credentials
- Optional GA4 source/medium CSV

## Workflow

1. Load guardrails. Abort if `autoPublish` is not `false` or caps exceed 1+1.
2. Pick **one** high-intent painkiller query from GSC striking-distance or `trackedPrompts`:
   - `how to [solve pain]`
   - `[competitor] alternative`
   - `[workflow] for [persona]`
3. Draft one markdown article with answer-first H2s, a comparison table, and valid `Article` + `FAQPage` JSON-LD from the same `brand.exactFacts`.
4. Pick the #1 decaying page (>15% click or impression drop, last 28d vs prior 28d) or the top striking-distance URL (positions 5–20).
5. Run query fan-out on that URL. Patch missing 40–80 word answers and internal links **on the existing page**. Do not create a second URL for a sub-question.
6. Stage both files on `seo-loop/YYYY-MM-DD`. Open a Linear issue if `LINEAR_API_KEY` and `LINEAR_TEAM_ID` are set. Open a GitHub PR. Wait for a human.

## CLI

```bash
npx geo-engine daily-loop --dry-run
npx geo-engine daily-loop --gsc-csv examples/gsc-performance.csv --dry-run
npx geo-engine daily-loop --gsc-csv examples/gsc-performance.csv --skip-linear
npx geo-engine daily-loop --json
```

`--dry-run` plans the article and fix without writing files or creating a branch.

## MCP

Tool: `run_daily_seo_loop`

```json
{ "dryRun": true, "gscCsv": "examples/gsc-performance.csv" }
```

MCP defaults to dry-run and `skipGit: true` so a chat session cannot merge to main.

## Manual fallback

If the CLI is unavailable:

1. Read `config/site.config.json` guardrails and `trackedPrompts`.
2. Write one problem-first draft under `content/YYYY-MM-DD-<slug>.md`. First sentence answers the query. Each H2 is followed by a 40–80 word passage. Embed Article + FAQPage JSON-LD.
3. On the decaying URL, add one H2 + 40–80 word answer per missing fan-out sub-query. Do not spin extra pages.
4. `git checkout -b seo-loop/YYYY-MM-DD`, commit only those content files, push, open a PR. Do not merge it yourself.
