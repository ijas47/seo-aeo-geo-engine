---
name: seo-opportunity-research
description: Weekly keyword opportunity research from SERP + GSC + converting pages. File Linear [seo-write] tickets for painkiller queries. Do not write the article here.
---

# Opportunity research (weekly)

Run once per week. Rank keywords by search volume, GSC position, and whether similar pages already convert. Create Linear tickets. Stop. The writer skill picks them up.

## Inputs

- SERP CSV or `SERPAPI_API_KEY` / DataForSEO
- Optional GSC Performance CSV or API
- Optional PostHog / conversions CSV so research follows customers, not vanity traffic

## Scoring

Prefer:

- Painkiller intent (`how to`, `[competitor] alternative`, `[workflow] for [persona]`)
- Striking-distance GSC queries (positions 5–20)
- Themes that match converting paths

Skip brand announcements and vanity queries.

## Linear

Each ticket title is prefixed `[seo-write]`. Body includes volume, reason, People Also Ask, and the conversion boost.

## CLI

```bash
npx geo-engine opportunities --serp-csv examples/serp-keywords.csv --gsc-csv examples/gsc-performance.csv --conversion-csv examples/conversions.csv --dry-run
npx geo-engine opportunities --serp-csv examples/serp-keywords.csv --limit 10
```

## MCP

Tool: `research_opportunities` (dry-run by default).

## Manual fallback

1. Export keywords with volume.
2. Cross-check GSC striking distance.
3. Open one Linear ticket per keyword. Do not draft the post yet.
