# SEO AEO GEO Engine

Open-source engine for **Google SEO**, **answer engine optimization (AEO / GEO)**, and **verify-first backlinks**. One brand config drives schema.org JSON-LD, AI-profile facts, citation tracking prompts, and publishing guardrails so the site and the models that quote it stay in sync.

This is not a bulk content mill. It writes slowly, stages everything as a pull request, and refuses outreach until the target URL is live.

## What it solves

- **Google SEO:** a daily **1+1 loop** — one new page, plus one decay or query-fan-out fix — instead of a firehose of thin posts.
- **AI answer engines / GEO:** tracked buyer-intent prompts for ChatGPT, Perplexity, Gemini, and AI Overviews, with 40–80 word passages that are actually quotable.
- **Entity consistency:** `Organization`, `Person` (`sameAs`), `Article`, and `FAQPage` JSON-LD generated from the same exact facts (pricing, features, locations, founders).
- **Verify-first backlinks:** check the live URL before any outreach. No speculative pitches against 404s or unshipped drafts.
- **No AI slop:** `autoPublish` is locked off. Caps are one new page and one fix per day. Passages outside the word window are rejected.

## Guardrails (built in)

| Rule | Default |
| --- | --- |
| Auto-publish | `false` (PR staging only) |
| New pages / day | `1` |
| Decay / fan-out fixes / day | `1` |
| Citable passage length | `40–80` words |
| Outreach | live URL verification required |

The config schema rejects `autoPublish: true` and anything above one new page or one fix per day.

## Quickstart

```bash
git clone https://github.com/ijas47/seo-aeo-geo-engine.git
cd seo-aeo-geo-engine
npm install
cp config/site.config.example.json config/site.config.json
```

Edit `config/site.config.json`: brand name, canonical URL, one-line description, exact facts, founder `sameAs` URLs, competitor domains, and 20–50 buyer-intent prompts.

```bash
npm run build
npx geo-engine schema --type organization
npx geo-engine guardrails
npx geo-engine prompts
```

`config/site.config.json` is gitignored. Keep secrets and live brand facts out of git.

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
npx geo-engine backlinks --input examples/backlink-candidates.json --json
```

`--input` auto-routes visibility reports vs candidate lists. `--dry-run` still fetches live; it skips writing `data/`.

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

Helpers also exposed: `gsc_opportunities`, `ga4_referrals`, `get_guardrails`, `list_tracked_prompts`.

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

| Skill | File | Daily outcome |
| --- | --- | --- |
| Daily 1+1 content and fix | [`skills/01-daily-content-and-fix.md`](skills/01-daily-content-and-fix.md) | 1 problem-first post + 1 decay/fan-out fix, staged as a human-reviewed PR |
| Query fan-out optimizer | [`skills/02-query-fanout-optimizer.md`](skills/02-query-fanout-optimizer.md) | 6–10 sub-queries scored ANSWERED/PARTLY/MISSING; 40–80 word patches on the existing URL |
| AI visibility tracker | [`skills/03-ai-visibility-tracker.md`](skills/03-ai-visibility-tracker.md) | Prompt × engine matrix, fact-drift vs `exactFacts`, citation share of voice |
| Backlink / mention hunter | [`skills/04-backlink-mention-hunter.md`](skills/04-backlink-mention-hunter.md) | Listicle gaps, unlinked mentions, broken competitor links — live HTTP 200 before any outreach |
| Parasite distribution | [`skills/05-parasite-distribution.md`](skills/05-parasite-distribution.md) | Real-founder presence on Reddit, LinkedIn, YouTube, directories; `sameAs` schema; zero astroturfing |

Load a skill into Grok / Claude Code / Cursor by pointing the agent at the markdown file, or paste the workflow when the CLI is unavailable.

## GitHub Action (daily PR)

[`.github/workflows/daily-seo-loop.yml`](.github/workflows/daily-seo-loop.yml) runs on `cron: '0 6 * * *'` and `workflow_dispatch`.

1. `npx tsx src/cli.ts daily-loop`
2. Push `seo-loop/YYYY-MM-DD` if the loop created it
3. `gh pr create --base main` for **human review**
4. Never auto-merges

Store optional secrets (`OPENAI_API_KEY`, `GSC_SITE_URL`, …) in the repo settings. `config/site.config.json` is gitignored; CI copies the example file when the live config is absent.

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
- `guardrails` — publishing and passage caps.

## Status

v0.1.0 ships the `geo-engine` CLI, the stdio MCP server (six canonical tools), five agent skills, the daily GitHub Action that opens a human-reviewed PR, config-driven entity JSON-LD, the pre-JS technical audit, query fan-out, GSC/GA4/Linear connectors, the AI citation monitor, and the verify-first backlink queue.

## License

MIT. See [LICENSE](LICENSE).
