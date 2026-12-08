#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Command } from "commander";
import { ZodError } from "zod";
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
  type FaqItem,
  type SiteConfig,
} from "./schemas/entity-graph.js";

const program = new Command();

program
  .name("geo-engine")
  .description(
    "SEO, AEO, and GEO engine: entity JSON-LD, pre-JS technical audit, query fan-out, GSC/GA4 connectors, daily 1+1 loop, AI citation monitor, and verify-first backlinks.",
  )
  .version("0.1.0")
  .option("-c, --config <path>", "Path to site config JSON", DEFAULT_CONFIG_PATH);

const entity = program
  .command("entity")
  .description("Emit schema.org JSON-LD from brand facts in site config");

entity
  .command("organization")
  .description("Organization JSON-LD with sameAs, offers, and founder references")
  .action(async () => {
    const config = await readConfig();
    printJson(buildOrganizationJsonLd(config.brand));
  });

entity
  .command("person")
  .description("Person JSON-LD with sameAs social URLs")
  .argument("[name]", "Founder name; defaults to the first founder")
  .action(async (name?: string) => {
    const config = await readConfig();
    const founder = findFounder(config.brand, name);
    printJson(buildPersonJsonLd(founder, config.brand));
  });

entity
  .command("article")
  .description("Article JSON-LD; passage must be 40–80 words unless config says otherwise")
  .requiredOption("--headline <text>", "Article headline")
  .requiredOption("--url <url>", "Canonical article URL")
  .requiredOption("--date-published <date>", "ISO date published")
  .requiredOption("--description <text>", "Short article description")
  .requiredOption("--passage <text>", "Citable passage (guardrail word count)")
  .option("--date-modified <date>", "ISO date modified")
  .option("--author <name>", "Founder name used as author")
  .action(
    async (options: {
      headline: string;
      url: string;
      datePublished: string;
      description: string;
      passage: string;
      dateModified?: string;
      author?: string;
    }) => {
      const config = await readConfig();
      printJson(
        buildArticleJsonLd({
          brand: config.brand,
          guardrails: config.guardrails,
          headline: options.headline,
          url: options.url,
          datePublished: options.datePublished,
          description: options.description,
          passage: options.passage,
          ...(options.dateModified !== undefined
            ? { dateModified: options.dateModified }
            : {}),
          ...(options.author !== undefined ? { authorName: options.author } : {}),
        }),
      );
    },
  );

entity
  .command("faq")
  .description("FAQPage JSON-LD from a JSON array of {question, answer}")
  .requiredOption("--qa <path>", "Path to FAQ items JSON")
  .option("--url <url>", "Canonical FAQ page URL")
  .action(async (options: { qa: string; url?: string }) => {
    const config = await readConfig();
    const items = await readFaqItems(options.qa);
    printJson(
      buildFaqPageJsonLd({
        brand: config.brand,
        guardrails: config.guardrails,
        items,
        ...(options.url !== undefined ? { url: options.url } : {}),
      }),
    );
  });

entity
  .command("graph")
  .description("Combined @graph of Organization plus every Person")
  .action(async () => {
    const config = await readConfig();
    printJson(buildEntityGraphJsonLd(config.brand));
  });

program
  .command("prompts")
  .description("Print tracked buyer-intent prompts")
  .action(async () => {
    const config = await readConfig();
    printJson(config.trackedPrompts);
  });

program
  .command("guardrails")
  .description("Print the anti-spam publishing guardrails")
  .action(async () => {
    const config = await readConfig();
    printJson(config.guardrails);
  });

program
  .command("audit")
  .description("Fetch raw HTML (no JS) and audit 20+ crawler/AI-bot signals")
  .argument("<target>", "Page URL, sitemap URL, or local HTML/XML file")
  .option("--max-pages <n>", "Max sitemap pages to audit", "20")
  .option("--timeout <ms>", "Fetch timeout in milliseconds", "15000")
  .action(async (target: string, options: { maxPages: string; timeout: string }) => {
    const report = await runTechnicalAudit(target, {
      maxPages: parsePositiveInt(options.maxPages, "max-pages"),
      timeoutMs: parsePositiveInt(options.timeout, "timeout"),
    });
    printJson(report);
  });

program
  .command("fanout")
  .description("Decompose a buyer prompt into query fan-out and score the page; patch the existing URL only")
  .requiredOption("--prompt <text>", "Buyer-intent prompt")
  .requiredOption("--source <path>", "Page URL or local markdown/HTML file")
  .option("--dry-run", "Heuristic fan-out; skip LLM even if API keys exist", false)
  .option("--model <id>", "OpenAI-compatible model id")
  .option("--base-url <url>", "OpenAI-compatible API base URL")
  .option("--timeout <ms>", "Fetch timeout in milliseconds", "15000")
  .action(
    async (options: {
      prompt: string;
      source: string;
      dryRun?: boolean;
      model?: string;
      baseUrl?: string;
      timeout: string;
    }) => {
      const config = await tryReadConfig();
      const report = await runFanoutAnalyzer({
        prompt: options.prompt,
        source: options.source,
        timeoutMs: parsePositiveInt(options.timeout, "timeout"),
        ...(options.dryRun === true ? { dryRun: true } : {}),
        ...(options.model !== undefined ? { model: options.model } : {}),
        ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
        ...(config !== undefined ? { config } : {}),
      });
      printJson(report);
    },
  );

program
  .command("gsc")
  .description("Pull GSC query/page metrics and list decay plus striking-distance opportunities")
  .option("--csv <path>", "Exported GSC Performance CSV or JSON (no API required)")
  .option("--csv-prior <path>", "Optional prior-window CSV when the main file has no Date column")
  .option("--site-url <url>", "GSC property URL (or set GSC_SITE_URL)")
  .option("--end-date <yyyy-mm-dd>", "Inclusive end date (default: two days ago)")
  .action(
    async (options: { csv?: string; csvPrior?: string; siteUrl?: string; endDate?: string }) => {
      const report = await loadGscReport({
        ...(options.csv !== undefined ? { csv: options.csv } : {}),
        ...(options.csvPrior !== undefined ? { csvPrior: options.csvPrior } : {}),
        ...(options.siteUrl !== undefined ? { siteUrl: options.siteUrl } : {}),
        ...(options.endDate !== undefined ? { endDate: options.endDate } : {}),
      });
      printJson(report);
    },
  );

program
  .command("ga4")
  .description("Separate organic Google sessions from ChatGPT, Perplexity, Gemini, Claude, and Copilot referrals")
  .option("--csv <path>", "CSV with source, medium, sessions")
  .option("--json <path>", "JSON array or {rows:[...]}")
  .option("--property-id <id>", "GA4 property id (or set GA4_PROPERTY_ID)")
  .action(async (options: { csv?: string; json?: string; propertyId?: string }) => {
    const report = await loadGa4Report({
      ...(options.csv !== undefined ? { csv: options.csv } : {}),
      ...(options.json !== undefined ? { json: options.json } : {}),
      ...(options.propertyId !== undefined ? { propertyId: options.propertyId } : {}),
    });
    printJson(report);
  });

program
  .command("loop")
  .description("Daily 1+1 loop: one painkiller article + one decay/fan-out fix, staged on seo-loop/YYYY-MM-DD (never merged)")
  .option("--gsc-csv <path>", "GSC Performance CSV")
  .option("--gsc-csv-prior <path>", "Prior-window GSC CSV")
  .option("--ga4-csv <path>", "GA4 source/medium CSV")
  .option("--content-dir <path>", "Directory for staged markdown", "content")
  .option("--date <yyyy-mm-dd>", "Loop date (default: today UTC)")
  .option("--dry-run", "Plan only: no files, no git branch, no Linear ticket", false)
  .option("--skip-git", "Write files but do not create a git branch", false)
  .option("--skip-linear", "Do not create a Linear review issue", false)
  .action(
    async (options: {
      gscCsv?: string;
      gscCsvPrior?: string;
      ga4Csv?: string;
      contentDir: string;
      date?: string;
      dryRun?: boolean;
      skipGit?: boolean;
      skipLinear?: boolean;
    }) => {
      const config = await readConfig();
      const report = await runDailyLoop({
        config,
        contentDir: options.contentDir,
        ...(options.date !== undefined ? { date: options.date } : {}),
        ...(options.dryRun === true ? { dryRun: true } : {}),
        ...(options.skipGit === true ? { skipGit: true } : {}),
        ...(options.skipLinear === true ? { skipLinear: true } : {}),
        gsc: {
          ...(options.gscCsv !== undefined ? { csv: options.gscCsv } : {}),
          ...(options.gscCsvPrior !== undefined ? { csvPrior: options.gscCsvPrior } : {}),
        },
        ga4: {
          ...(options.ga4Csv !== undefined ? { csv: options.ga4Csv } : {}),
        },
      });
      printJson(report);
    },
  );

program
  .command("citations")
  .description("Query configured AI engines for tracked prompts and score brand citations, fact accuracy, competitors, and third-party URLs")
  .option("--engines <list>", "Comma-separated: openai,gemini,perplexity,openrouter")
  .option("--limit <n>", "Max tracked prompts to query")
  .option("--fixture <path>", "Recorded AI answers JSON (no API keys required)")
  .option("--out <path>", "Persist timestamped runs (default data/ai-visibility.json)")
  .option("--dry-run", "Score only; do not write data/ai-visibility.json", false)
  .action(
    async (options: {
      engines?: string;
      limit?: string;
      fixture?: string;
      out?: string;
      dryRun?: boolean;
    }) => {
      const config = await readConfig();
      const engines = parseEngines(options.engines);
      const report = await runCitationMonitor({
        config,
        ...(engines !== undefined ? { engines } : {}),
        ...(options.limit !== undefined ? { limit: parsePositiveInt(options.limit, "limit") } : {}),
        ...(options.fixture !== undefined ? { fixture: options.fixture } : {}),
        ...(options.out !== undefined ? { persistPath: options.out } : {}),
        ...(options.dryRun === true ? { dryRun: true } : {}),
      });
      printJson(report);
    },
  );

program
  .command("backlinks")
  .description("Verify live URLs before outreach; export a manual review queue (never sends email)")
  .option("--from-visibility <path>", "ai-visibility.json or a citations report")
  .option("--unlinked <path>", "CSV/JSON of unlinked brand mention URLs")
  .option("--broken <path>", "CSV/JSON of dead competitor backlink URLs")
  .option("--candidates <path>", "JSON/CSV candidate list")
  .option("--out-dir <path>", "Directory for verified-backlink-queue.json/csv (default data/)")
  .option("--max-pages <n>", "Max URLs to fetch live", "40")
  .option("--timeout <ms>", "Fetch timeout in milliseconds", "15000")
  .option("--dry-run", "Verify but do not write queue files", false)
  .action(
    async (options: {
      fromVisibility?: string;
      unlinked?: string;
      broken?: string;
      candidates?: string;
      outDir?: string;
      maxPages: string;
      timeout: string;
      dryRun?: boolean;
    }) => {
      const config = await readConfig();
      const report = await runBacklinkVerifier({
        config,
        maxPages: parsePositiveInt(options.maxPages, "max-pages"),
        timeoutMs: parsePositiveInt(options.timeout, "timeout"),
        ...(options.fromVisibility !== undefined ? { visibility: options.fromVisibility } : {}),
        ...(options.unlinked !== undefined ? { unlinked: options.unlinked } : {}),
        ...(options.broken !== undefined ? { broken: options.broken } : {}),
        ...(options.candidates !== undefined ? { candidates: options.candidates } : {}),
        ...(options.outDir !== undefined ? { outDir: options.outDir } : {}),
        ...(options.dryRun === true ? { dryRun: true } : {}),
      });
      printJson(report);
    },
  );

await run(program);

async function run(cli: Command): Promise<void> {
  try {
    await cli.parseAsync(process.argv);
  } catch (error) {
    if (error instanceof ZodError) {
      console.error("Invalid site config or FAQ payload:");
      console.error(error.errors.map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`).join("\n"));
      process.exitCode = 1;
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  }
}

async function readConfig(): Promise<SiteConfig> {
  const options = program.opts<{ config: string }>();
  return loadSiteConfig(options.config);
}

async function tryReadConfig(): Promise<SiteConfig | undefined> {
  const options = program.opts<{ config: string }>();
  return tryLoadSiteConfig(options.config);
}

function parseEngines(value: string | undefined): LlmProvider[] | undefined {
  if (value === undefined || value.trim().length === 0) {
    return undefined;
  }
  const allowed: LlmProvider[] = ["openai", "openrouter", "gemini", "perplexity"];
  const engines: LlmProvider[] = [];
  for (const part of value.split(",")) {
    const engine = part.trim().toLowerCase();
    if (!allowed.includes(engine as LlmProvider)) {
      throw new Error(`Unknown engine "${part.trim()}". Use openai, gemini, perplexity, or openrouter.`);
    }
    engines.push(engine as LlmProvider);
  }
  return engines;
}

function parsePositiveInt(value: string, flag: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`--${flag} must be a positive integer.`);
  }
  return parsed;
}

async function readFaqItems(path: string): Promise<FaqItem[]> {
  const raw = await readFile(resolve(path), "utf8");
  const parsed: unknown = JSON.parse(raw);
  return zArray(parsed);
}

function zArray(value: unknown): FaqItem[] {
  if (!Array.isArray(value)) {
    throw new Error("FAQ payload must be a JSON array of {question, answer} objects.");
  }
  return value.map((item) => FaqItemSchema.parse(item));
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
