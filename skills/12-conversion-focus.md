---
name: seo-conversion-focus
description: Rank pages that convert (PostHog HogQL or CSV) and boost matching keywords in opportunity research. Traffic without conversions is not the goal.
---

# Conversion focus

Opportunity research follows customers. Pull converting paths, extract themes from the slug, and boost keywords that match those themes.

## Inputs

- `POSTHOG_API_KEY` + `POSTHOG_PROJECT_ID` (+ optional `POSTHOG_HOST`, `POSTHOG_CONVERSION_EVENT`)
- or `--csv examples/conversions.csv` (`path,conversions,visitors`)

## CLI

```bash
npx geo-engine conversions --csv examples/conversions.csv
npx geo-engine conversions --event signup_completed
```

## MCP

Tool: `conversion_focus`.

## Manual fallback

Export landing-page conversions. Write the top 5 paths on the brief. Prefer those topics over high-volume vanity queries.
