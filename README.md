# SEO AEO GEO Engine

Open-source engine for **Google SEO**, **answer engine optimization (AEO / GEO)**, and **verify-first backlinks**. One brand config drives schema.org JSON-LD, AI-profile facts, citation tracking prompts, and publishing guardrails so the site and the models that quote it stay in sync.

This is not a bulk content mill. It writes slowly, QA-gates every draft, and refuses outreach until the target URL is live. Email is never sent.

## What it solves

- **Google SEO:** a daily **1+1 loop** — one new page, plus one decay or query-fan-out fix — instead of a firehose of thin posts.
- **Weekly research → Linear → write → QA → publish:** SERP + GSC + converting pages become `[seo-write]` tickets; the article pipeline rewrites until QA passes, then posts if `autoPublish` is true.
- **AI answer engines / GEO:** tracked buyer-intent prompts for ChatGPT, Perplexity, Gemini, and AI Overviews, with 40–80 word passages that are actually quotable.
- **Entity consistency:** `Organization`, `Person` (`sameAs`), `Article`, and `FAQPage` JSON-LD generated from the same exact facts (pricing, features, locations, founders).
- **Verify-first backlinks:** twelve tactics, live HTTP 200, pitch/result tracker. No speculative pitches against 404s. Never sends email.
- **No AI slop:** seventh-grade reading level, slop-phrase bans, `requireQaBeforePublish: true`, 1+1 daily caps.

## Guardrails (built in)

| Rule | Default |
| --- | --- |
| Auto-publish | `false` (set `true` only after you trust the QA gate) |
| QA before publish | `true` |
| Max reading grade | `7` (Flesch-Kincaid) |
| New pages / day | `1` |
| Decay / fan-out fixes / day | `1` |
| Citable passage length | `40–80` words |
| Outreach | live URL verification; never sends email |

The schema still caps new pages and fixes at 1 per day. `autoPublish` is a boolean (example stays `false`). GitHub Actions never auto-merge the daily-loop PR. The article pipeline posts only when `autoPublish` is true **and** `AUTO_PUBLISH=true` is set as a secret.

## Quickstart

```bash
git clone https://github.com/ijas47/seo-aeo-geo-engine.git
cd seo-aeo-geo-engine
npm install
cp config/site.config.example.json config/site.config.json
```

Edit `config/site.config.json`: brand name, canonical URL, one-line description, exact facts, founder `sameAs` URLs, competitor domains, and 20–50 buyer-intent prompts.

```bash
cp .env.example .env
npm run build
npx geo-engine schema --type organization
npx geo-engine guardrails
npx geo-engine prompts
```

`config/site.config.json` and `.env` are gitignored. Keep secrets and live brand facts out of git.

Every subcommand prints a readable table by default. Pass `--json` (global or per-command) for machine-readable output.

```bash
npx geo-engine --json audit https://example.com/page
npx geo-engine schema --type person --json
```

Point at another config with `-c path/to/site.config.json`.

## CLI

Binary: `geo-engine` (`./dist/cli.js` after `npm run build`, or `npx tsx src/cli.ts` during development).

### `geo-engine audit <url>`

Fetch raw HTML with **no JavaScript**. Matches how many search and AI crawlers still see the page.

```bash
npx geo-engine audit https://example.com/page
npx geo-engine audit https://example.com/sitemap.xml --max-pages 10
npx geo-engine audit ./examples/pages/listicle-gap.html --json
```

Signals include HTTP status, HTTPS, Content-Type, JS-shell detection, `robots.txt` reachability, **GPTBot / ClaudeBot / PerplexityBot / Google-Extended / OAI-SearchBot** allow rules, noindex, canonical presence/conflicts/self-reference, title presence and length, single H1, title↔H1 alignment, heading hierarchy, meta description, image `alt`, internal vs external links, Open Graph (`og:title`, `og:description`, `og:image`, `og:url`), JSON-LD presence and parse validity, `lang`, viewport, charset, and thin raw-HTML word count.

Each signal is `critical`, `warning`, or `pass`, with a concrete **Before → After** fix.

### `geo-engine fanout --prompt "<query>" --target <url-or-file>`

Decompose a buyer prompt into 6–10 narrower follow-up queries, score the page, and emit 40–80 word patches for **the existing URL only**.

```bash
npx geo-engine fanout --prompt "How do I get my SaaS cited in ChatGPT answers?" --target ./README.md --dry-run
npx geo-engine fanout --prompt "Best open-source GEO engine" --target https://example.com/geo
npx geo-engine fanout --prompt "Best open-source GEO engine" --target ./README.md --json
```

`--source` is an alias for `--target`. `--dry-run` forces heuristic decomposition even if API keys exist.

Scoring:

- **ANSWERED** — matching explicit heading and a standalone 40–80 word passage immediately underneath.
- **PARTLY** — the concept is mentioned but buried or not quotable.
- **MISSING** — not on the page.

Set `OPENAI_API_KEY` or `OPENROUTER_API_KEY` for LLM fan-out. Optional: `OPENAI_BASE_URL`, `OPENAI_MODEL`, `OPENROUTER_MODEL`.

### `geo-engine daily-loop [--dry-run]`

Plan (or stage) the daily **1+1** loop: one problem-first article plus one decay or striking-distance fix. Commits to `seo-loop/YYYY-MM-DD`. **Never merges to `main`.**

```bash
npx geo-engine daily-loop --dry-run
npx geo-engine daily-loop --gsc-csv examples/gsc-performance.csv --ga4-csv examples/ga4-referrals.csv --dry-run
npx geo-engine daily-loop --gsc-csv examples/gsc-performance.csv --skip-linear
npx geo-engine daily-loop --json
```

`loop` is an alias. `--dry-run` plans without writing files, creating a branch, or opening Linear.

Live behavior:

1. Draft **one** problem-first article from a high-intent painkiller query (`how to…`, `[competitor] alternative`, `[workflow] for [persona]`). Never a brand announcement. Markdown includes answer-first H2s, a comparison table, and valid `Article` + `FAQPage` JSON-LD.
2. Patch **one** decaying or striking-distance page with 40–80 word fan-out answers and internal links.
3. Commit those files on `seo-loop/YYYY-MM-DD` and open a Linear review issue when `LINEAR_API_KEY` and `LINEAR_TEAM_ID` are set.
4. If that branch already exists, the loop stops (one run per day).

**GSC** reads the Search Console API (service account JSON or OAuth refresh token) or a Performance CSV:

- `GOOGLE_APPLICATION_CREDENTIALS` / `GSC_SERVICE_ACCOUNT_JSON`
- `GSC_OAUTH_CLIENT_ID`, `GSC_OAUTH_CLIENT_SECRET`, `GSC_OAUTH_REFRESH_TOKEN`
- `GSC_SITE_URL` (e.g. `https://example.com/` or `sc-domain:example.com`)

Decay = clicks or impressions down more than 15% in the last 28 days vs the prior 28 days. Striking distance = positions 5–20 with enough impressions and CTR below the position benchmark.

**GA4** uses the Data API (`GA4_PROPERTY_ID`) or a source/medium CSV and splits sessions into organic Google vs AI referrers: `chatgpt.com`, `perplexity.ai`, `gemini.google.com`, `claude.ai`, `copilot.microsoft.com`.

**Linear** is optional. Missing env vars skip the ticket.

### `geo-engine ai-check [--limit 10]`

Walk `trackedPrompts` and query whichever engines have keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `PERPLEXITY_API_KEY`, `OPENROUTER_API_KEY`). Default limit is **10**.

Each answer is scored for:

- Brand mention: `cited_with_link`, `mentioned_unlinked`, or `absent`
- Fact accuracy against `brand.exactFacts` (pricing, features, locations) to catch hallucinations
- Competitor brands named in the answer
- Exact third-party URLs (listicles, directories, Reddit, reviews)

Timestamped runs persist to `data/ai-visibility.json` (gitignored). The report includes Share of Voice vs competitors and the listicles currently winning citations.

```bash
npx geo-engine ai-check --fixture examples/ai-answers.json --dry-run
npx geo-engine ai-check --limit 10
npx geo-engine ai-check --engines perplexity,gemini --limit 10
npx geo-engine ai-check --fixture examples/ai-answers.json --json
```

`citations` is an alias. `--dry-run` skips the write. Use `--fixture examples/ai-answers.json` when you have no API keys.

### `geo-engine backlinks --input <urls-file-or-ai-report>`

Never sends email. Ingests candidates from a URL list, candidate JSON/CSV, or an `ai-check` visibility report. Every URL is fetched live:

- HTTP 200 required
- Discard dead, spammy, or already-linked pages
- Record title, author/editor, context paragraph, and outbound `rel` (`dofollow` / `nofollow` / `ugc` / `sponsored`)

Verified opportunities land in `data/verified-backlink-queue.json` and `.csv` with a tailored pitch that quotes the exact section. Founder review is mandatory.

```bash
npx geo-engine backlinks --input examples/backlink-candidates.json --dry-run
npx geo-engine backlinks --input data/ai-visibility.json --dry-run
npx geo-engine backlinks --from-visibility data/ai-visibility.json --unlinked examples/unlinked-mentions.csv --broken examples/broken-competitor-backlinks.csv
npx geo-engine backlinks --tactic mentions --unlinked examples/unlinked-mentions.csv --dry-run
npx geo-engine backlinks --tactic recover --input examples/own-urls.csv --dry-run
npx geo-engine pitches
```

`--input` auto-routes visibility reports vs candidate lists. `--dry-run` still fetches live; it skips writing `data/`. `--tactic` runs one of 12 verify-first plays (recover, mentions, competitor, dead-resource, outdated, roundup, tool, template, research, journalist, visual, video). `pitches` records `draft|ready|sent|replied|linked|skipped`. Never sends email.

### `geo-engine schema --type <organization|person|article|faq>`

Generate schema.org JSON-LD from `brand.exactFacts`. Article passages and FAQ answers must satisfy the 40–80 word guardrail.

```bash
npx geo-engine schema --type organization
npx geo-engine schema --type person
npx geo-engine schema --type article \
  --headline "How query fan-out creates content gaps" \
  --url "https://example.com/query-fan-out" \
  --date-published 2026-12-08 \
  --description "Why AI Overviews expand a query into many sub-questions." \
  --passage "Google AI Overviews expand a single query into many related sub-questions. Those fan-out questions expose gaps in existing pages. The engine fills one gap per day with a 40 to 80 word passage, then stages the change as a pull request so nothing goes live without review."
npx geo-engine schema --type faq --qa ./path/to/faq.json
npx geo-engine schema --type organization --json
```

`--type graph` emits a combined `@graph`. `entity organization|person|article|faq|graph` remains as a compatibility alias.

### Extra commands

```bash
npx geo-engine prompts
npx geo-engine guardrails
npx geo-engine gsc --csv examples/gsc-performance.csv
npx geo-engine ga4 --csv examples/ga4-referrals.csv
npx geo-engine serp --csv examples/serp-keywords.csv
npx geo-engine conversions --csv examples/conversions.csv
npx geo-engine screenshot --url https://example.com
npx geo-engine opportunities --serp-csv examples/serp-keywords.csv --dry-run
npx geo-engine brief --keyword "how to get cited in chatgpt" --dry-run
npx geo-engine write --keyword "how to get cited in chatgpt" --dry-run
npx geo-engine qa --file content/draft.md
npx geo-engine article --keyword "how to get cited in chatgpt" --dry-run
npx geo-engine weekly-audit --gsc-csv examples/gsc-performance.csv --dry-run
npx geo-engine feedback --note "Answer the query in sentence one."
npx geo-engine linear list --lane seo-write
```

## MCP server

Stdio MCP server for Grok Bot, Claude Code, Cursor, and any MCP host.

```bash
npm run mcp
# or: npx tsx src/mcp-server.ts
```

Optional `GEO_ENGINE_CONFIG` overrides the config path (default `config/site.config.json`).

Canonical tools:

| Tool | Maps to |
| --- | --- |
| `audit_page` | `geo-engine audit` |
| `analyze_query_fanout` | `geo-engine fanout` |
| `run_daily_seo_loop` | `geo-engine daily-loop` (dry-run + skipGit by default) |
| `check_ai_visibility` | `geo-engine ai-check` (limit 10; dry-run unless `persist`) |
| `verify_backlink_targets` | `geo-engine backlinks` (dry-run by default; never email) |
| `generate_entity_schema` | `geo-engine schema --type …` |
| `research_opportunities` | `geo-engine opportunities` |
| `write_content_brief` | `geo-engine brief` |
| `write_article` | `geo-engine write` |
| `qa_content` | `geo-engine qa` |
| `publish_article` | `geo-engine publish` |
| `run_article_pipeline` | `geo-engine article` |
| `weekly_performance_audit` | `geo-engine weekly-audit` |
| `conversion_focus` | `geo-engine conversions` |
| `capture_screenshot` | `geo-engine screenshot` |
| `serp_keywords` | `geo-engine serp` |
| `founder_feedback` | `geo-engine feedback` |
| `backlink_tactic` | `geo-engine backlinks --tactic` |
| `pitch_tracker` | `geo-engine pitches` |
| `linear_board` | `geo-engine linear` |

Helpers also exposed: `gsc_opportunities`, `ga4_referrals`, `get_guardrails`, `list_tracked_prompts`. Mutating MCP tools default to dry-run.

### Host registration (`mcpServers`)

```json
{
  "mcpServers": {
    "geo-engine": {
      "command": "npx",
      "args": ["tsx", "src/mcp-server.ts"],
      "env": {
        "GEO_ENGINE_CONFIG": "config/site.config.json"
      }
    }
  }
}
```

After `npm run build`, you can point `args` at `dist/mcp-server.js` instead.

Cursor / Claude Code / Grok: drop that object into the host MCP config, restart the host, and call `audit_page` or `run_daily_seo_loop` with `{ "dryRun": true }`.

## Agent skills

Self-contained playbooks in `skills/`. Each one works with the CLI, the MCP tools, or a fully manual fallback (no binary required).

| Skill | File | Outcome |
| --- | --- | --- |
| Daily 1+1 content and fix | [`skills/01-daily-content-and-fix.md`](skills/01-daily-content-and-fix.md) | 1 problem-first post + 1 decay/fan-out fix, staged as a human-reviewed PR |
| Query fan-out optimizer | [`skills/02-query-fanout-optimizer.md`](skills/02-query-fanout-optimizer.md) | 6–10 sub-queries scored ANSWERED/PARTLY/MISSING; 40–80 word patches on the existing URL |
| AI visibility tracker | [`skills/03-ai-visibility-tracker.md`](skills/03-ai-visibility-tracker.md) | Prompt × engine matrix, fact-drift vs `exactFacts`, citation share of voice |
| Backlink / mention hunter | [`skills/04-backlink-mention-hunter.md`](skills/04-backlink-mention-hunter.md) | Listicle gaps, unlinked mentions, broken competitor links — live HTTP 200 before any outreach |
| Parasite distribution | [`skills/05-parasite-distribution.md`](skills/05-parasite-distribution.md) | Real-founder presence on Reddit, LinkedIn, YouTube, directories; `sameAs` schema; zero astroturfing |
| Opportunity research | [`skills/06-opportunity-research.md`](skills/06-opportunity-research.md) | Weekly SERP + GSC + conversions → Linear `[seo-write]` tickets |
| Content brief | [`skills/07-content-brief.md`](skills/07-content-brief.md) | Outline, allowed facts, screenshot slot, founder notes |
| Blog writer | [`skills/08-blog-writer.md`](skills/08-blog-writer.md) | One article; starts Linear; does not publish |
| Content QA | [`skills/09-content-qa.md`](skills/09-content-qa.md) | Grade ≤ 7, anti-slop, exactFacts, image, CTA |
| Article pipeline | [`skills/10-article-pipeline.md`](skills/10-article-pipeline.md) | Write → QA ≤ 3 rewrites → publish → Linear Done |
| Performance audit | [`skills/11-performance-audit.md`](skills/11-performance-audit.md) | Weekly decay/striking/conversion/technical → `[seo-improve]` |
| Conversion focus | [`skills/12-conversion-focus.md`](skills/12-conversion-focus.md) | PostHog or CSV converting paths steer keyword research |
| Backlink tactics | [`skills/13-backlink-tactics.md`](skills/13-backlink-tactics.md) | All 12 verify-first plays; never email |
| Pitch tracker | [`skills/14-pitch-tracker.md`](skills/14-pitch-tracker.md) | draft/ready/sent/replied/linked/skipped; recovered vs new |
| Founder feedback | [`skills/15-founder-feedback.md`](skills/15-founder-feedback.md) | Closed loop notes applied on the next brief |

Load a skill into Grok / Claude Code / Cursor by pointing the agent at the markdown file, or paste the workflow when the CLI is unavailable.

## GitHub Actions

| Workflow | When | What |
| --- | --- | --- |
| [`.github/workflows/daily-seo-loop.yml`](.github/workflows/daily-seo-loop.yml) | `0 6 * * *` | 1+1 loop, open a PR, **never auto-merge** |
| [`.github/workflows/weekly-opportunity-research.yml`](.github/workflows/weekly-opportunity-research.yml) | Mondays 07:00 UTC | SERP + GSC + conversions → Linear `[seo-write]` |
| [`.github/workflows/weekly-performance-audit.yml`](.github/workflows/weekly-performance-audit.yml) | Mondays 08:00 UTC | Decay / striking / conversion / technical → `[seo-improve]` |
| [`.github/workflows/daily-article-pipeline.yml`](.github/workflows/daily-article-pipeline.yml) | `0 9 * * *` | Next Linear ticket: write → QA → publish **only if** `AUTO_PUBLISH=true` |

Store optional secrets (`OPENAI_API_KEY`, `GSC_SITE_URL`, `LINEAR_API_KEY`, `SERPAPI_API_KEY`, `POSTHOG_API_KEY`, `SCREENSHOTONE_ACCESS_KEY`, `PUBLISH_WEBHOOK_URL`, `AUTO_PUBLISH`, …) in the repo settings. `config/site.config.json` is gitignored; CI copies the example file when the live config is absent. Copy `.env.example` locally.

## Entity graph

`src/schemas/entity-graph.ts` is the source of truth for brand facts.

- **Organization** — name, url, description, `sameAs`, `knowsAbout` (features), `areaServed` (locations), `makesOffer` (pricing), founder references.
- **Person** — name, `jobTitle`, `sameAs` social URLs, `worksFor` pointing at the organization `@id`.
- **Article** — headline, publisher, founder-author, citable `articleBody` passage checked against the word-count guardrail.
- **FAQPage** — question/answer pairs; each answer is a 40–80 word passage.

Use `geo-engine schema --type graph` to emit a single `@graph` so site metadata, llms.txt-style AI profiles, and on-page JSON-LD cannot drift.

## Config shape

See `config/site.config.example.json`.

- `brand.exactFacts` — pricing, features, locations. These strings are the only claims the JSON-LD generators will repeat.
- `brand.founders[].socialUrls` — become Person `sameAs` and roll up onto Organization `sameAs`.
- `competitors` — domains used later by the gap filler.
- `trackedPrompts` — 20–50 buyer-intent questions for ChatGPT, Perplexity, Gemini, and AI Overviews.
- `guardrails` — publishing, QA, reading grade, and passage caps.

## Status

v0.2.0 ships the full playbook loop: SERP / screenshot / PostHog connectors (CSV fallback), weekly opportunity research, content brief, writer, 7th-grade QA, QA-gated publish + Linear Done, weekly performance audits, conversion focus, founder feedback, twelve verify-first backlink tactics, pitch/result tracker, CLI + MCP for every engine, 15 skills, and GitHub Actions for daily 1+1 (PR only), weekly research, weekly audit, and the article pipeline (publish gated by `AUTO_PUBLISH`).

## License

MIT. See [LICENSE](LICENSE).
