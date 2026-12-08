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

v0.1.0 ships config, entity JSON-LD, the pre-JS technical audit, and the query fan-out analyzer. The daily 1+1 loop, citation tracker, and verify-first backlink engine land in follow-up commits.

## License

MIT. See [LICENSE](LICENSE).
