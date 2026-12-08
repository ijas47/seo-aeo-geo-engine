---
name: query-fanout-optimizer
description: Decompose a buyer prompt into 6–10 Google AI Overview-style sub-queries, score the existing page ANSWERED/PARTLY/MISSING, and patch 40–80 word quotable answers onto that same URL.
---

# Query fan-out optimizer

Google AI Overviews expand one query into many related questions. This skill fills those gaps **on the page that already ranks**. It never recommends a thin supporting URL, tag page, or location page.

## Guardrails

- Emit 6–10 sub-queries, inclusive
- Score each as `ANSWERED`, `PARTLY`, or `MISSING`
- `ANSWERED` requires a matching explicit heading **and** a 40–80 word standalone passage immediately underneath (no "in this article" hedging)
- Patches target the existing page only
- Daily publishing cap is unchanged: still 1 new page + 1 fix

## Coverage rules

| Score | Meaning |
| --- | --- |
| ANSWERED | Matching H2/H3 + 40–80 word direct answer under it |
| PARTLY | Concept is on the page but buried, hedged, or outside the word window |
| MISSING | Sub-query is not addressed |

## Workflow

1. Take one buyer-intent prompt and one URL or local markdown/HTML file.
2. Fetch **raw HTML, no JavaScript**.
3. Decompose the prompt (LLM if `OPENAI_API_KEY` or `OPENROUTER_API_KEY` is set; heuristic otherwise).
4. Score each sub-query against headings and leading passages.
5. Write one answer-first H2 block per `PARTLY`/`MISSING` item. Fit `minPassageWords`–`maxPassageWords` from site config.
6. Insert the blocks into the existing page. Stop.

## CLI

```bash
npx geo-engine fanout --prompt "How do I get my SaaS cited in ChatGPT answers?" --target ./README.md --dry-run
npx geo-engine fanout --prompt "Best open-source GEO engine" --target https://example.com/geo
npx geo-engine fanout --prompt "Best open-source GEO engine" --target ./README.md --json
```

`--source` is an alias for `--target`. `--dry-run` forces heuristic decomposition.

## MCP

Tool: `analyze_query_fanout`

```json
{
  "prompt": "How do I get my SaaS cited in ChatGPT answers?",
  "target": "./README.md",
  "dryRun": true
}
```

## Manual fallback

1. Write 6–10 follow-ups a buyer would ask next (definition, steps, cost, vs alternatives, who it is for, mistakes, measurement).
2. For each, search the page for a heading that matches the intent. If the paragraph under it is not 40–80 words and self-contained, rewrite that paragraph.
3. If there is no heading, add `## <question as a statement>` plus one 40–80 word answer. Do not create a new URL.
