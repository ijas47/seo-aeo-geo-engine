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
  "organization_jsonld",
  "Generate Organization JSON-LD from the site config brand facts, including sameAs, pricing offers, features, locations, and founder references.",
  {},
  async () => {
    const config = await loadSiteConfig(configPath);
    return text(buildOrganizationJsonLd(config.brand));
  },
);

server.tool(
  "person_jsonld",
  "Generate Person JSON-LD with sameAs social URLs for a founder listed in site config.",
  {
    name: z
      .string()
      .optional()
      .describe("Founder name. Defaults to the first founder in site config."),
  },
  async ({ name }) => {
    const config = await loadSiteConfig(configPath);
    const founder = findFounder(config.brand, name);
    return text(buildPersonJsonLd(founder, config.brand));
  },
);

server.tool(
  "article_jsonld",
  "Generate Article JSON-LD. The citable passage must satisfy the 40–80 word guardrail from site config.",
  {
    headline: z.string().min(1),
    url: z.string().url(),
    datePublished: z.string().min(1),
    description: z.string().min(1),
    passage: z.string().min(1),
    dateModified: z.string().optional(),
    authorName: z.string().optional(),
  },
  async (input) => {
    const config = await loadSiteConfig(configPath);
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
  },
);

server.tool(
  "faq_jsonld",
  "Generate FAQPage JSON-LD. Each answer is checked against the passage word-count guardrail.",
  {
    items: z.array(FaqItemSchema).min(1),
    url: z.string().url().optional(),
  },
  async ({ items, url }) => {
    const config = await loadSiteConfig(configPath);
    return text(
      buildFaqPageJsonLd({
        brand: config.brand,
        guardrails: config.guardrails,
        items,
        ...(url !== undefined ? { url } : {}),
      }),
    );
  },
);

server.tool(
  "entity_graph_jsonld",
  "Generate a combined schema.org @graph of Organization plus every Person so site metadata and AI profiles share the same facts.",
  {},
  async () => {
    const config = await loadSiteConfig(configPath);
    return text(buildEntityGraphJsonLd(config.brand));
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

server.tool(
  "technical_audit",
  "Fetch raw HTML without executing JavaScript and audit 20+ crawler signals: HTTP, AI robots.txt (GPTBot, ClaudeBot, PerplexityBot, Google-Extended, OAI-SearchBot), canonical, title/H1, meta, headings, image alt, links, Open Graph, and JSON-LD. Returns Before -> After fixes.",
  {
    target: z.string().min(1).describe("Page URL, sitemap URL, or local HTML/XML path"),
    maxPages: z.number().int().positive().optional().describe("Max sitemap pages (default 20)"),
  },
  async ({ target, maxPages }) => {
    const report = await runTechnicalAudit(target, {
      ...(maxPages !== undefined ? { maxPages } : {}),
    });
    return text(report);
  },
);

server.tool(
  "fanout_analyze",
  "Decompose a buyer prompt into 6–10 query-fan-out sub-queries, score the page ANSWERED/PARTLY/MISSING, and return 40–80 word patches for the EXISTING page only (never new URLs).",
  {
    prompt: z.string().min(8).describe("Buyer-intent prompt"),
    source: z.string().min(1).describe("Page URL or local markdown/HTML file"),
    dryRun: z
      .boolean()
      .optional()
      .describe("Force heuristic mode even if OPENAI_API_KEY or OPENROUTER_API_KEY is set"),
  },
  async ({ prompt, source, dryRun }) => {
    const config = await tryLoadSiteConfig(configPath);
    const report = await runFanoutAnalyzer({
      prompt,
      source,
      ...(dryRun === true ? { dryRun: true } : {}),
      ...(config !== undefined ? { config } : {}),
    });
    return text(report);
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
  "daily_loop",
  "Plan the daily 1+1 loop (one painkiller article + one decay/fan-out fix). Defaults to dry-run so MCP never writes git or merges to main.",
  {
    gscCsv: z.string().optional(),
    ga4Csv: z.string().optional(),
    dryRun: z.boolean().optional().describe("Default true in MCP"),
    date: z.string().optional(),
  },
  async ({ gscCsv, ga4Csv, dryRun, date }) => {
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
  "ai_citations",
  "Score tracked prompts against AI engines for brand mention status, fact accuracy vs exactFacts, competitor mentions, and third-party citation URLs. Defaults to fixture/dry-run so MCP does not persist unless persist is true.",
  {
    fixture: z.string().optional().describe("Path to recorded answers JSON"),
    engines: z.array(z.enum(["openai", "openrouter", "gemini", "perplexity"])).optional(),
    limit: z.number().int().positive().optional(),
    dryRun: z.boolean().optional().describe("Default true"),
    persist: z.boolean().optional().describe("Write data/ai-visibility.json"),
  },
  async ({ fixture, engines, limit, dryRun, persist }) => {
    const config = await loadSiteConfig(configPath);
    const report = await runCitationMonitor({
      config,
      dryRun: persist === true ? false : dryRun !== false,
      ...(fixture !== undefined ? { fixture } : {}),
      ...(engines !== undefined ? { engines: engines as LlmProvider[] } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    return text(report);
  },
);

server.tool(
  "verify_backlinks",
  "Verify live URLs (listicle gaps, unlinked mentions, broken competitor backlinks) and return a manual outreach queue. Never sends email. Defaults to dry-run (no data/ writes).",
  {
    candidates: z.string().optional(),
    visibility: z.string().optional(),
    unlinked: z.string().optional(),
    broken: z.string().optional(),
    dryRun: z.boolean().optional().describe("Default true"),
    maxPages: z.number().int().positive().optional(),
  },
  async ({ candidates, visibility, unlinked, broken, dryRun, maxPages }) => {
    const config = await loadSiteConfig(configPath);
    const report = await runBacklinkVerifier({
      config,
      dryRun: dryRun !== false,
      ...(candidates !== undefined ? { candidates } : {}),
      ...(visibility !== undefined ? { visibility } : {}),
      ...(unlinked !== undefined ? { unlinked } : {}),
      ...(broken !== undefined ? { broken } : {}),
      ...(maxPages !== undefined ? { maxPages } : {}),
    });
    return text(report);
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("seo-aeo-geo-engine MCP server listening on stdio");

function text(value: unknown): { content: Array<{ type: "text"; text: string }> } {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}
