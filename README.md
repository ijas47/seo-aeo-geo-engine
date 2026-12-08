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
npx geo-engine entity graph
npx geo-engine guardrails
npx geo-engine prompts
```

`config/site.config.json` is gitignored. Keep secrets and live brand facts out of git.

### CLI

```bash
npm run dev -- entity organization
npx geo-engine entity person
npx geo-engine entity article \
  --headline "How query fan-out creates content gaps" \
  --url "https://example.com/query-fan-out" \
  --date-published 2026-12-08 \
  --description "Why AI Overviews expand a query into many sub-questions." \
  --passage "Google AI Overviews expand a single query into many related sub-questions. Those fan-out questions expose gaps in existing pages. The engine fills one gap per day with a 40 to 80 word passage, then stages the change as a pull request so nothing goes live without review."
npx geo-engine entity faq --qa ./path/to/faq.json
npx geo-engine audit https://example.com/page
npx geo-engine audit https://example.com/sitemap.xml --max-pages 10
npx geo-engine fanout --prompt "How do I get my SaaS cited in ChatGPT answers?" --source ./README.md --dry-run
npx geo-engine gsc --csv examples/gsc-performance.csv
npx geo-engine ga4 --csv examples/ga4-referrals.csv
npx geo-engine loop --gsc-csv examples/gsc-performance.csv --ga4-csv examples/ga4-referrals.csv --dry-run
npx geo-engine citations --fixture examples/ai-answers.json --dry-run
npx geo-engine backlinks --candidates examples/backlink-candidates.json --dry-run
```

Point at another config with `-c path/to/site.config.json`.

### Technical audit (pre-JS)

`geo-engine audit` fetches the raw HTTP body. It does not execute JavaScript, which matches how many search and AI crawlers still see the page.

Signals include HTTP status, HTTPS, Content-Type, JS-shell detection, `robots.txt` reachability, **GPTBot / ClaudeBot / PerplexityBot / Google-Extended / OAI-SearchBot** allow rules, noindex, canonical presence/conflicts/self-reference, title presence and length, single H1, title↔H1 alignment, heading hierarchy, meta description, image `alt`, internal vs external links, Open Graph (`og:title`, `og:description`, `og:image`, `og:url`), JSON-LD presence and parse validity, `lang`, viewport, charset, and thin raw-HTML word count.

Each signal is `critical`, `warning`, or `pass`, with a concrete **Before → After** fix.

### Query fan-out

`geo-engine fanout` takes a buyer prompt plus a page URL or local markdown/HTML file.

1. Decompose the prompt into 6–10 narrower follow-up queries (LLM when `OPENAI_API_KEY` or `OPENROUTER_API_KEY` is set; heuristic/`--dry-run` otherwise).
2. Score each sub-query against the page:
   - **ANSWERED** — matching explicit heading and a standalone 40–80 word passage immediately underneath.
   - **PARTLY** — the concept is mentioned but buried or not quotable.
   - **MISSING** — not on the page.
3. Emit answer-first markdown blocks to **patch the existing page**. It will not recommend thin extra URLs.

```bash
export OPENAI_API_KEY=...
# or: export OPENROUTER_API_KEY=...
# optional: OPENAI_BASE_URL, OPENAI_MODEL, OPENROUTER_MODEL
npx geo-engine fanout --prompt "Best open-source GEO engine" --source https://example.com/geo
```

### GSC, GA4, and the daily 1+1 loop

**Google Search Console** reads the Search Console API (service account JSON or OAuth refresh token) or a Performance CSV:

- `GOOGLE_APPLICATION_CREDENTIALS` / `GSC_SERVICE_ACCOUNT_JSON`
- `GSC_OAUTH_CLIENT_ID`, `GSC_OAUTH_CLIENT_SECRET`, `GSC_OAUTH_REFRESH_TOKEN`
- `GSC_SITE_URL` (e.g. `https://example.com/` or `sc-domain:example.com`)

It pulls up to 16 months of query and page rows and returns:

- **Decay candidates** — pages whose clicks or impressions dropped more than 15% in the last 28 days vs the prior 28 days.
- **Striking-distance opportunities** — queries in positions 5–20 with enough impressions and CTR below the position benchmark.

**GA4** uses the Data API (`GA4_PROPERTY_ID`) or a source/medium CSV and splits sessions into organic Google vs AI referrers: `chatgpt.com`, `perplexity.ai`, `gemini.google.com`, `claude.ai`, `copilot.microsoft.com`.

**Linear** is optional. When `LINEAR_API_KEY` and `LINEAR_TEAM_ID` are set, the daily loop opens a review issue with the staged branch, target queries, and a reminder not to merge to `main`. Missing env vars skip the ticket.

**Daily loop** (`geo-engine loop`) enforces `maxNewPagesPerDay: 1`, `maxPageFixesPerDay: 1`, and `autoPublish: false`:

1. Draft **one** problem-first article from a high-intent painkiller query (`how to…`, `[competitor] alternative`, `[workflow] for [persona]`). Never a brand announcement. The markdown includes answer-first H2s, a comparison table, and valid `Article` + `FAQPage` JSON-LD.
2. Patch **one** decaying or striking-distance page with 40–80 word fan-out answers and internal links.
3. Commit those files on `seo-loop/YYYY-MM-DD` and open a Linear review issue when `LINEAR_API_KEY` and `LINEAR_TEAM_ID` are set.
4. **Never merge to `main`.** If that branch already exists, the loop stops (one run per day).

```bash
npx geo-engine loop --gsc-csv examples/gsc-performance.csv --dry-run
# live staging (still no merge):
npx geo-engine loop --gsc-csv examples/gsc-performance.csv --skip-linear
```

### AI citation monitor

`geo-engine citations` walks `trackedPrompts` and queries whichever engines have keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `PERPLEXITY_API_KEY`, `OPENROUTER_API_KEY`). Each answer is scored for:

- Brand mention: `cited_with_link`, `mentioned_unlinked`, or `absent`
- Fact accuracy against `brand.exactFacts` (pricing, features, locations) to catch hallucinations
- Competitor brands named in the answer
- Exact third-party URLs (listicles, directories, Reddit, reviews)

Timestamped runs persist to `data/ai-visibility.json` (gitignored). The report includes Share of Voice vs competitors and the listicles currently winning citations. Use `--fixture examples/ai-answers.json` when you have no API keys. `--dry-run` skips the write.

```bash
npx geo-engine citations --fixture examples/ai-answers.json --dry-run
# live (writes data/ai-visibility.json):
npx geo-engine citations --engines perplexity,gemini --limit 10
```

### Verify-first backlinks

`geo-engine backlinks` never sends email. It ingests candidates from citation-monitor listicle gaps (competitors present, brand absent), unlinked brand mentions, and dead competitor backlink URLs. Every URL is fetched live:

- HTTP 200 required
- Discard dead, spammy, or already-linked pages
- Record title, author/editor, context paragraph, and outbound `rel` (`dofollow` / `nofollow` / `ugc` / `sponsored`)

Verified opportunities land in `data/verified-backlink-queue.json` and `.csv` with a tailored pitch that quotes the exact section. Founder review is mandatory.

```bash
npx geo-engine backlinks --candidates examples/backlink-candidates.json --dry-run
npx geo-engine backlinks --from-visibility data/ai-visibility.json --unlinked examples/unlinked-mentions.csv --broken examples/broken-competitor-backlinks.csv
```

### MCP

```bash
npm run mcp
```

Stdio MCP server for Cursor, Claude, or any MCP host. Optional `GEO_ENGINE_CONFIG` overrides the config path (default `config/site.config.json`).

Tools:

- `organization_jsonld`
- `person_jsonld`
- `article_jsonld`
- `faq_jsonld`
- `entity_graph_jsonld`
- `get_guardrails`
- `list_tracked_prompts`
- `technical_audit`
- `fanout_analyze`
- `gsc_opportunities`
- `ga4_referrals`
- `daily_loop` (dry-run by default)
- `ai_citations` (dry-run by default)
- `verify_backlinks` (dry-run by default; never sends email)

Example host config:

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

## Entity graph

`src/schemas/entity-graph.ts` is the source of truth for brand facts.

- **Organization** — name, url, description, `sameAs`, `knowsAbout` (features), `areaServed` (locations), `makesOffer` (pricing), founder references.
- **Person** — name, `jobTitle`, `sameAs` social URLs, `worksFor` pointing at the organization `@id`.
- **Article** — headline, publisher, founder-author, citable `articleBody` passage checked against the word-count guardrail.
- **FAQPage** — question/answer pairs; each answer is a 40–80 word passage.

Use `entity graph` to emit a single `@graph` so site metadata, llms.txt-style AI profiles, and on-page JSON-LD cannot drift.

## Config shape

See `config/site.config.example.json`.

- `brand.exactFacts` — pricing, features, locations. These strings are the only claims the JSON-LD generators will repeat.
- `brand.founders[].socialUrls` — become Person `sameAs` and roll up onto Organization `sameAs`.
- `competitors` — domains used later by the gap filler.
- `trackedPrompts` — 20–50 buyer-intent questions for ChatGPT, Perplexity, Gemini, and AI Overviews.
- `guardrails` — publishing and passage caps.

## Status

v0.1.0 ships config, entity JSON-LD, the pre-JS technical audit, query fan-out, GSC/GA4/Linear connectors, the daily 1+1 staged loop, the AI citation monitor, and the verify-first backlink queue.

## License

MIT. See [LICENSE](LICENSE).
