---
name: seo-backlink-tactics
description: Run one of 12 verify-first backlink tactics. Research and draft only. Never send email. Never invent pages, contacts, or stats.
---

# Twelve backlink tactics

AI researches and drafts. A human sends. Recovered links and new links are tracked separately.

| Tactic | CLI | What it does |
| --- | --- | --- |
| recover | `--tactic recover --input examples/own-urls.csv` | Own 404 destinations → redirect map |
| mentions | `--tactic mentions --unlinked examples/unlinked-mentions.csv` | Live unlinked brand mentions |
| competitor | `--tactic competitor --input examples/backlink-candidates.json` | Resource matches from competitor referrers |
| dead-resource | `--tactic dead-resource --broken examples/broken-competitor-backlinks.csv` | Replace others' dead resources |
| outdated | `--tactic outdated --input <urls>` | Stale advice vs `exactFacts` |
| roundup | `--tactic roundup --from-visibility data/ai-visibility.json` | Listicle gaps |
| tool | `--tactic tool` | Small free-tool brief (do not claim links) |
| template | `--tactic template` | Usable template brief |
| research | `--tactic research` | Checkable-number brief; stop if no dataset |
| journalist | `--tactic journalist --input examples/journalist-requests.json` | Match requests you can actually answer |
| visual | `--tactic visual` | Diagram brief |
| video | `--tactic video` | Demo-video brief |

## CLI

```bash
npx geo-engine backlinks --tactic mentions --unlinked examples/unlinked-mentions.csv --dry-run
npx geo-engine backlinks --tactic recover --input examples/own-urls.csv --dry-run
npx geo-engine backlinks --tactic journalist --input examples/journalist-requests.json --dry-run
```

## MCP

Tool: `backlink_tactic` (dry-run by default). Never sends mail.

## Manual fallback

Open the live URL. If it 404s, skip. If it already links you, skip. Quote the exact paragraph in a founder-signed note. Send it yourself.
