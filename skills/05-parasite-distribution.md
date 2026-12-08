---
name: parasite-distribution
description: Earn high-trust platform presence on Reddit, LinkedIn, YouTube, and directories using the real founder identity and Person/Organization sameAs schema. Zero astroturfing, zero fake accounts, zero comment spam.
---

# Parasite distribution (real identity only)

"Parasite SEO" here means **publishing as yourself on platforms Google and answer engines already trust** — Reddit, LinkedIn, YouTube, GitHub, and reputable directories — then wiring those URLs into `Person.sameAs` / `Organization.sameAs`. It does not mean doorway domains, fake bylines, or scraped content.

## Non-negotiable rules

- Use the founder name, photo, and bio from `config/site.config.json`
- Every public profile URL must appear in `brand.founders[].socialUrls` so `geo-engine schema --type person` emits matching `sameAs`
- No sockpuppets, no purchased Reddit accounts, no "as a simple soldier" comments, no undisclosed affiliate roundups
- No automated posting. One real contribution, then stop and wait for a human reply
- Facts on every platform must match `brand.exactFacts` (pricing, features, locations). If the model later quotes a profile, the quote must be true

## Where presence belongs

| Platform | What to publish | What to add to sameAs |
| --- | --- | --- |
| GitHub | The repo, README, and founder account | `https://github.com/<handle>` |
| LinkedIn | Founder profile + one long-form post per week max, answering a tracked prompt | LinkedIn profile URL |
| YouTube | Occasional screen-share of the daily loop or a fan-out patch. Real voice, real name | Channel URL |
| Reddit | Answer a question you actually know, in the subreddit it belongs. Disclose the project when you mention it | Profile URL if public |
| Directories | G2, AlternativeTo, SaaSHub, Product Hunt — one accurate listing, no keyword stuffing | Listing URL only after it is live |

## Workflow

1. Generate current schema so profiles cannot drift:

```bash
npx geo-engine schema --type person
npx geo-engine schema --type organization
npx geo-engine schema --type person --json
```

2. For each empty `sameAs` slot, create the **real** profile first. Put the live URL into `brand.founders[].socialUrls`. Re-emit JSON-LD and ship it on the site (via the daily loop PR, not a hotfix on main).
3. Pick one tracked prompt from `npx geo-engine prompts`. Answer it in public in 40–80 words that could be quoted. Link the canonical page once, in context.
4. Run `npx geo-engine ai-check --limit 10` the following week. If a directory or Reddit thread is now cited, pass it to skill `04-backlink-mention-hunter` only if we are missing from that URL.

## MCP

Tool: `generate_entity_schema`

```json
{ "type": "person" }
```

```json
{ "type": "organization" }
```

Use `check_ai_visibility` later to see whether those sameAs URLs are the ones models cite.

## Manual fallback

1. Open `config/site.config.json`. Copy the founder name, role, and social URLs.
2. On LinkedIn/GitHub/YouTube/Reddit, use that exact name. Bio may restate `oneLineDescription` and one pricing fact, nothing extra.
3. When a directory asks for pricing, paste `brand.exactFacts.pricing` verbatim.
4. If you cannot disclose that you work on the project, do not mention the project. Sit the thread out.
