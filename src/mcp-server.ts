#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { runFanoutAnalyzer } from "./engines/fanout-analyzer.js";
import { runTechnicalAudit } from "./engines/technical-audit.js";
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

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("seo-aeo-geo-engine MCP server listening on stdio");

function text(value: unknown): { content: Array<{ type: "text"; text: string }> } {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}
