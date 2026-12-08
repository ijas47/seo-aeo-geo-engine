---
name: ai-visibility-tracker
description: Run the tracked-prompt matrix across ChatGPT/OpenAI, Gemini, Perplexity, and OpenRouter. Score brand citations, fact drift against exactFacts, competitor mentions, and third-party listicles winning share of voice.
---

# AI visibility tracker

Use this skill to measure whether answer engines cite the brand, quote accurate facts, or send buyers to competitor roundups instead.

## What to score (every prompt × engine)

- Brand mention: `cited_with_link`, `mentioned_unlinked`, or `absent`
- Fact accuracy vs `brand.exactFacts` (pricing, features, locations). Flag `contradicted` and `hallucinated` claims (invented prices, wrong city, closed-source when the license is MIT)
- Competitor brands named in the answer
- Exact third-party URLs: listicles, directories, Reddit threads, reviews

Persist timestamped runs to `data/ai-visibility.json` (gitignored). The delta report is Share of Voice plus new vs dropped listicles.

## Workflow

1. Load `trackedPrompts` (20–50 buyer questions) from site config.
2. Query configured engines. Keys: `OPENAI_API_KEY`, `GEMINI_API_KEY`, `PERPLEXITY_API_KEY`, `OPENROUTER_API_KEY`.
3. If no keys, score a recorded fixture (`examples/ai-answers.json`).
4. Extract markdown links and raw URLs. Classify owned vs competitor vs listicle/directory/reddit/review.
5. Compare brand sentences to `exactFacts`. Any `$` amount not in exactFacts is a hallucination.
6. Compute Share of Voice = brand-present cells / (brand-present + competitor mentions).
7. Hand listicle **gaps** (competitors present, brand absent) to skill `04-backlink-mention-hunter`.

Default limit is **10** prompts so a daily run stays cheap. Raise it only for a weekly full matrix.

## CLI

```bash
npx geo-engine ai-check --fixture examples/ai-answers.json --dry-run
npx geo-engine ai-check --limit 10
npx geo-engine ai-check --engines perplexity,gemini --limit 10
npx geo-engine ai-check --fixture examples/ai-answers.json --json
```

`citations` is an alias for `ai-check`. `--dry-run` skips writing `data/ai-visibility.json`.

## MCP

Tool: `check_ai_visibility`

```json
{
  "limit": 10,
  "fixture": "examples/ai-answers.json",
  "dryRun": true
}
```

## Manual fallback

1. Paste each tracked prompt into ChatGPT, Gemini, and Perplexity (logged-out or a clean profile when possible).
2. Record: did they name the brand, link the canonical URL, name competitors, and cite third-party URLs?
3. For every sentence about the brand, check it against `brand.exactFacts`. Log invented prices or locations as hallucinations.
4. Store the run with an ISO timestamp. Compare Share of Voice to last week. Do not "correct" the models with fake comments or sockpuppet prompts.
