---
name: seo-performance-audit
description: Weekly audit of decaying pages, striking-distance queries, converting URLs, and technical failures. File Linear [seo-improve] tickets with optional screenshots.
---

# Performance audit (weekly)

Run once per week. Improve existing URLs. Do not spin new thin pages for a sub-question.

## Sources

- GSC decay (>15% clicks or impressions, 28d vs prior 28d)
- Striking distance (positions 5–20, weak CTR)
- Converting paths from PostHog / CSV
- Technical audit criticals on the homepage / sitemap sample
- Optional screenshots of the failing URL

## Linear

Tickets are prefixed `[seo-improve]`. Body tells the agent to fan-out-patch the existing page, QA, then publish.

## CLI

```bash
npx geo-engine weekly-audit --gsc-csv examples/gsc-performance.csv --conversion-csv examples/conversions.csv --dry-run
npx geo-engine weekly-audit --screenshot --limit 8
```

## MCP

Tool: `weekly_performance_audit` (dry-run by default).
