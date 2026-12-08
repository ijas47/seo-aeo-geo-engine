#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadGa4Report } from "./connectors/ga4.js";
import { loadGscReport } from "./connectors/gsc.js";
import { runCitationMonitor } from "./engines/ai-citation-monitor.js";
import { runBacklinkVerifier } from "./engines/backlink-verifier.js";
import { runDailyLoop } from "./engines/daily-loop.js";
import { runFanoutAnalyzer } from "./engines/fanout-analyzer.js";
import { runTechnicalAudit } from "./engines/technical-audit.js";
import type { LlmProvider } from "./lib/llm.js";
import { DEFAULT_CONFIG_PATH, loadSiteConfig, tryLoadSiteConfig } from "./config.js";
import {
  FaqItemSchema,
  buildArticleJsonLd,
  buildEntityGraphJsonLd,
  buildFaqPageJsonLd,
  buildOrganizationJsonLd,
  buildPersonJsonLd,
  findFounder,
} from "./schemas/entity-graph.js";

const configPath = process.env.GEO_ENGINE_CONFIG ?? DEFAULT_CONFIG_PATH;

const server = new McpServer({
  name: "seo-aeo-geo-engine",
  version: "0.1.0",
});

server.tool(
  "audit_page",
  "Fetch raw HTML without executing JavaScript and audit crawler/AI-bot signals (HTTP, robots.txt for GPTBot/ClaudeBot/PerplexityBot/Google-Extended/OAI-SearchBot, canonical, title/H1, OG, JSON-LD). Returns Before → After fixes.",
  {
    url: z.string().min(1).describe("Page URL, sitemap URL, or local HTML/XML path"),
    maxPages: z.number().int().positive().optional().describe("Max sitemap pages (default 20)"),
  },
  async ({ url, maxPages }) => {
    const report = await runTechnicalAudit(url, {
      ...(maxPages !== undefined ? { maxPages } : {}),
    });
    return text(report);
  },
);

server.tool(
  "analyze_query_fanout",
  "Decompose a buyer prompt into 6–10 query-fan-out sub-queries, score the page ANSWERED/PARTLY/MISSING, and return 40–80 word patches for the EXISTING page only (never new URLs).",
  {
    prompt: z.string().min(8).describe("Buyer-intent prompt"),
    target: z.string().min(1).describe("Page URL or local markdown/HTML file"),
    dryRun: z.boolean().optional().describe("Heuristic mode even if API keys exist"),
  },
  async ({ prompt, target, dryRun }) => {
    const config = await tryLoadSiteConfig(configPath);
    const report = await runFanoutAnalyzer({
      prompt,
      source: target,
      ...(dryRun === true ? { dryRun: true } : {}),
      ...(config !== undefined ? { config } : {}),
    });
    return text(report);
  },
);

server.tool(
  "run_daily_seo_loop",
  "Plan the daily 1+1 loop (one painkiller article + one decay/fan-out fix). Defaults to dry-run so MCP never writes git or merges to main.",
  {
    dryRun: z.boolean().optional().describe("Default true in MCP"),
    gscCsv: z.string().optional(),
    ga4Csv: z.string().optional(),
    date: z.string().optional(),
  },
  async ({ dryRun, gscCsv, ga4Csv, date }) => {
    const config = await loadSiteConfig(configPath);
    const report = await runDailyLoop({
      config,
      dryRun: dryRun !== false,
      skipGit: true,
      skipLinear: dryRun !== false,
      ...(date !== undefined ? { date } : {}),
      gsc: {
        ...(gscCsv !== undefined ? { csv: gscCsv } : {}),
      },
      ga4: {
        ...(ga4Csv !== undefined ? { csv: ga4Csv } : {}),
      },
    });
    return text(report);
  },
);

server.tool(
  "check_ai_visibility",
  "Query configured AI engines for tracked prompts and score brand mention status, fact accuracy vs exactFacts, competitor mentions, and third-party citation URLs. Default limit 10. Dry-run unless persist is true.",
  {
    limit: z.number().int().positive().optional().describe("Max prompts (default 10)"),
    fixture: z.string().optional().describe("Path to recorded answers JSON"),
    engines: z.array(z.enum(["openai", "openrouter", "gemini", "perplexity"])).optional(),
    dryRun: z.boolean().optional(),
    persist: z.boolean().optional(),
  },
  async ({ limit, fixture, engines, dryRun, persist }) => {
    const config = await loadSiteConfig(configPath);
    const report = await runCitationMonitor({
      config,
      limit: limit ?? 10,
      dryRun: persist === true ? false : dryRun !== false,
      ...(fixture !== undefined ? { fixture } : {}),
      ...(engines !== undefined ? { engines: engines as LlmProvider[] } : {}),
    });
    return text(report);
  },
);

server.tool(
  "verify_backlink_targets",
  "Verify live URLs (listicle gaps, unlinked mentions, broken competitor backlinks) and return a manual outreach queue. Never sends email. Defaults to dry-run (no data/ writes).",
  {
    input: z.string().optional().describe("URL list, candidate JSON/CSV, or ai-visibility report"),
    candidates: z.string().optional(),
    visibility: z.string().optional(),
    unlinked: z.string().optional(),
    broken: z.string().optional(),
    dryRun: z.boolean().optional().describe("Default true"),
    maxPages: z.number().int().positive().optional(),
  },
  async ({ input, candidates, visibility, unlinked, broken, dryRun, maxPages }) => {
    const config = await loadSiteConfig(configPath);
    const routed = input !== undefined ? routeInput(input) : {};
    const report = await runBacklinkVerifier({
      config,
      dryRun: dryRun !== false,
      ...(candidates !== undefined ? { candidates } : {}),
      ...(visibility !== undefined ? { visibility } : {}),
      ...(unlinked !== undefined ? { unlinked } : {}),
      ...(broken !== undefined ? { broken } : {}),
      ...(maxPages !== undefined ? { maxPages } : {}),
      ...routed,
    });
    return text(report);
  },
);

server.tool(
  "generate_entity_schema",
  "Generate schema.org JSON-LD (organization, person, article, faq, or combined graph) from brand facts in site config. Article passages and FAQ answers must satisfy the 40–80 word guardrail.",
  {
    type: z.enum(["organization", "person", "article", "faq", "graph"]),
    name: z.string().optional().describe("Founder name for Person"),
    headline: z.string().optional(),
    url: z.string().optional(),
    datePublished: z.string().optional(),
    description: z.string().optional(),
    passage: z.string().optional(),
    dateModified: z.string().optional(),
    authorName: z.string().optional(),
    items: z.array(FaqItemSchema).optional(),
  },
  async (input) => {
    const config = await loadSiteConfig(configPath);
    if (input.type === "organization") {
      return text(buildOrganizationJsonLd(config.brand));
    }
    if (input.type === "person") {
      return text(buildPersonJsonLd(findFounder(config.brand, input.name), config.brand));
    }
    if (input.type === "graph") {
      return text(buildEntityGraphJsonLd(config.brand));
    }
    if (input.type === "article") {
      if (!input.headline || !input.url || !input.datePublished || !input.description || !input.passage) {
        throw new Error("article schema requires headline, url, datePublished, description, and passage.");
      }
      return text(
        buildArticleJsonLd({
          brand: config.brand,
          guardrails: config.guardrails,
          headline: input.headline,
          url: input.url,
          datePublished: input.datePublished,
          description: input.description,
          passage: input.passage,
          ...(input.dateModified !== undefined ? { dateModified: input.dateModified } : {}),
          ...(input.authorName !== undefined ? { authorName: input.authorName } : {}),
        }),
      );
    }
    if (!input.items || input.items.length === 0) {
      throw new Error("faq schema requires items: [{question, answer}].");
    }
    return text(
      buildFaqPageJsonLd({
        brand: config.brand,
        guardrails: config.guardrails,
        items: input.items,
        ...(input.url !== undefined ? { url: input.url } : {}),
      }),
    );
  },
);

server.tool(
  "gsc_opportunities",
  "Load Google Search Console metrics (API or CSV) and return decay candidates (>15% drop over 28 days) plus striking-distance queries (positions 5–20, weak CTR).",
  {
    csv: z.string().optional().describe("Path to GSC Performance CSV/JSON"),
    csvPrior: z.string().optional().describe("Optional prior-window CSV"),
    siteUrl: z.string().optional(),
  },
  async ({ csv, csvPrior, siteUrl }) => {
    const report = await loadGscReport({
      ...(csv !== undefined ? { csv } : {}),
      ...(csvPrior !== undefined ? { csvPrior } : {}),
      ...(siteUrl !== undefined ? { siteUrl } : {}),
    });
    return text(report);
  },
);

server.tool(
  "ga4_referrals",
  "Separate traditional organic Google sessions from AI answer engine referrals (chatgpt.com, perplexity.ai, gemini.google.com, claude.ai, copilot.microsoft.com).",
  {
    csv: z.string().optional(),
    json: z.string().optional(),
    propertyId: z.string().optional(),
  },
  async ({ csv, json, propertyId }) => {
    const report = await loadGa4Report({
      ...(csv !== undefined ? { csv } : {}),
      ...(json !== undefined ? { json } : {}),
      ...(propertyId !== undefined ? { propertyId } : {}),
    });
    return text(report);
  },
);

server.tool(
  "get_guardrails",
  "Return the anti-spam publishing guardrails: PR-only staging, 1 new page/day, 1 decay or fan-out fix/day, and passage length.",
  {},
  async () => {
    const config = await loadSiteConfig(configPath);
    return text(config.guardrails);
  },
);

server.tool(
  "list_tracked_prompts",
  "List buyer-intent prompts tracked across ChatGPT, Perplexity, Gemini, and AI Overviews.",
  {},
  async () => {
    const config = await loadSiteConfig(configPath);
    return text(config.trackedPrompts);
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("seo-aeo-geo-engine MCP server listening on stdio");

function routeInput(input: string): { visibility?: string; candidates?: string } {
  const lower = input.toLowerCase();
  if (lower.includes("ai-visibility") || lower.includes("visibility")) {
    return { visibility: input };
  }
  return { candidates: input };
}

function text(value: unknown): { content: Array<{ type: "text"; text: string }> } {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}
