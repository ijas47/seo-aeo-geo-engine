#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Command } from "commander";
import { ZodError } from "zod";
import { loadGa4Report, type Ga4Report } from "./connectors/ga4.js";
import { loadGscReport, type GscReport } from "./connectors/gsc.js";
import { runCitationMonitor, type VisibilityReport } from "./engines/ai-citation-monitor.js";
import { runBacklinkVerifier, type BacklinkQueue } from "./engines/backlink-verifier.js";
import { runDailyLoop, type DailyLoopReport } from "./engines/daily-loop.js";
import { runFanoutAnalyzer, type FanoutReport } from "./engines/fanout-analyzer.js";
import { runTechnicalAudit, type TechnicalAuditReport } from "./engines/technical-audit.js";
import { formatKeyValues, formatTable, printJson, printText } from "./lib/format.js";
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
  type JsonLdNode,
  type SiteConfig,
} from "./schemas/entity-graph.js";

const program = new Command();

program
  .name("geo-engine")
  .description(
    "SEO, AEO, and GEO engine: audit, query fan-out, daily 1+1 loop, AI citation check, verify-first backlinks, and entity schema.",
  )
  .version("0.1.0")
  .option("-c, --config <path>", "Path to site config JSON", DEFAULT_CONFIG_PATH)
  .option("--json", "Print machine-readable JSON instead of a table", false);

program
  .command("audit")
  .description("Fetch raw HTML (no JS) and audit 20+ crawler/AI-bot signals")
  .argument("<url>", "Page URL, sitemap URL, or local HTML/XML file")
  .option("--max-pages <n>", "Max sitemap pages to audit", "20")
  .option("--timeout <ms>", "Fetch timeout in milliseconds", "15000")
  .option("--json", "Print JSON instead of a table")
  .action(async (url: string, options: { maxPages: string; timeout: string } & JsonOpt) => {
    const report = await runTechnicalAudit(url, {
      maxPages: parsePositiveInt(options.maxPages, "max-pages"),
      timeoutMs: parsePositiveInt(options.timeout, "timeout"),
    });
    emit(options, report, () => formatAudit(report));
  });

program
  .command("fanout")
  .description("Decompose a buyer prompt into 6–10 sub-queries and patch the existing page only")
  .requiredOption("--prompt <query>", "Buyer-intent prompt")
  .option("--target <url-or-file>", "Page URL or local markdown/HTML file")
  .option("--source <url-or-file>", "Alias for --target")
  .option("--dry-run", "Heuristic fan-out; skip LLM even if API keys exist", false)
  .option("--model <id>", "OpenAI-compatible model id")
  .option("--base-url <url>", "OpenAI-compatible API base URL")
  .option("--timeout <ms>", "Fetch timeout in milliseconds", "15000")
  .option("--json", "Print JSON instead of a table")
  .action(
    async (options: {
      prompt: string;
      target?: string;
      source?: string;
      dryRun?: boolean;
      model?: string;
      baseUrl?: string;
      timeout: string;
    } & JsonOpt) => {
      const target = options.target ?? options.source;
      if (target === undefined) {
        throw new Error("Provide --target <url-or-file> (or --source).");
      }
      const config = await tryReadConfig();
      const report = await runFanoutAnalyzer({
        prompt: options.prompt,
        source: target,
        timeoutMs: parsePositiveInt(options.timeout, "timeout"),
        ...(options.dryRun === true ? { dryRun: true } : {}),
        ...(options.model !== undefined ? { model: options.model } : {}),
        ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
        ...(config !== undefined ? { config } : {}),
      });
      emit(options, report, () => formatFanout(report));
    },
  );

program
  .command("daily-loop")
  .alias("loop")
  .description("Daily 1+1 loop: one painkiller article + one decay/fan-out fix on seo-loop/YYYY-MM-DD (never merged)")
  .option("--gsc-csv <path>", "GSC Performance CSV")
  .option("--gsc-csv-prior <path>", "Prior-window GSC CSV")
  .option("--ga4-csv <path>", "GA4 source/medium CSV")
  .option("--content-dir <path>", "Directory for staged markdown", "content")
  .option("--date <yyyy-mm-dd>", "Loop date (default: today UTC)")
  .option("--dry-run", "Plan only: no files, no git branch, no Linear ticket", false)
  .option("--skip-git", "Write files but do not create a git branch", false)
  .option("--skip-linear", "Do not create a Linear review issue", false)
  .option("--json", "Print JSON instead of a table")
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
    } & JsonOpt) => {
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
      emit(options, report, () => formatDailyLoop(report));
    },
  );

program
  .command("ai-check")
  .alias("citations")
  .description("Query configured AI engines for tracked prompts; score citations, fact drift, and share of voice")
  .option("--engines <list>", "Comma-separated: openai,gemini,perplexity,openrouter")
  .option("--limit <n>", "Max tracked prompts to query", "10")
  .option("--fixture <path>", "Recorded AI answers JSON (no API keys required)")
  .option("--out <path>", "Persist timestamped runs (default data/ai-visibility.json)")
  .option("--dry-run", "Score only; do not write data/ai-visibility.json", false)
  .option("--json", "Print JSON instead of a table")
  .action(
    async (options: {
      engines?: string;
      limit: string;
      fixture?: string;
      out?: string;
      dryRun?: boolean;
    } & JsonOpt) => {
      const config = await readConfig();
      const engines = parseEngines(options.engines);
      const report = await runCitationMonitor({
        config,
        limit: parsePositiveInt(options.limit, "limit"),
        ...(engines !== undefined ? { engines } : {}),
        ...(options.fixture !== undefined ? { fixture: options.fixture } : {}),
        ...(options.out !== undefined ? { persistPath: options.out } : {}),
        ...(options.dryRun === true ? { dryRun: true } : {}),
      });
      emit(options, report, () => formatVisibility(report));
    },
  );

program
  .command("backlinks")
  .description("Verify live URLs before outreach; export a manual review queue (never sends email)")
  .option("--input <path>", "URL list, candidate JSON/CSV, or ai-visibility report")
  .option("--from-visibility <path>", "ai-visibility.json or a citations report")
  .option("--unlinked <path>", "CSV/JSON of unlinked brand mention URLs")
  .option("--broken <path>", "CSV/JSON of dead competitor backlink URLs")
  .option("--candidates <path>", "JSON/CSV candidate list")
  .option("--out-dir <path>", "Directory for verified-backlink-queue.json/csv (default data/)")
  .option("--max-pages <n>", "Max URLs to fetch live", "40")
  .option("--timeout <ms>", "Fetch timeout in milliseconds", "15000")
  .option("--dry-run", "Verify but do not write queue files", false)
  .option("--json", "Print JSON instead of a table")
  .action(
    async (options: {
      input?: string;
      fromVisibility?: string;
      unlinked?: string;
      broken?: string;
      candidates?: string;
      outDir?: string;
      maxPages: string;
      timeout: string;
      dryRun?: boolean;
    } & JsonOpt) => {
      const config = await readConfig();
      const routed = options.input !== undefined ? await routeBacklinkInput(options.input) : {};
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
        ...routed,
      });
      emit(options, report, () => formatBacklinks(report));
    },
  );

program
  .command("schema")
  .description("Generate schema.org JSON-LD from brand facts in site config")
  .requiredOption("--type <organization|person|article|faq>", "Entity type to emit")
  .option("--name <founder>", "Founder name for Person JSON-LD")
  .option("--headline <text>", "Article headline")
  .option("--url <url>", "Canonical URL for Article or FAQPage")
  .option("--date-published <date>", "ISO date published")
  .option("--description <text>", "Article description")
  .option("--passage <text>", "Citable Article passage (guardrail word count)")
  .option("--date-modified <date>", "ISO date modified")
  .option("--author <name>", "Founder name used as Article author")
  .option("--qa <path>", "FAQ items JSON array of {question, answer}")
  .option("--json", "Print JSON instead of a table")
  .action(
    async (options: {
      type: string;
      name?: string;
      headline?: string;
      url?: string;
      datePublished?: string;
      description?: string;
      passage?: string;
      dateModified?: string;
      author?: string;
      qa?: string;
    } & JsonOpt) => {
      const node = await buildSchema(options);
      emit(options, node, () => formatSchema(options.type, node));
    },
  );

const entity = program
  .command("entity")
  .description("Alias for schema --type … (kept for compatibility)");

entity
  .command("organization")
  .option("--json", "Print JSON instead of a table")
  .action(async (options: JsonOpt) => {
    const node = await buildSchema({ type: "organization" });
    emit(options, node, () => formatSchema("organization", node));
  });

entity
  .command("person")
  .argument("[name]", "Founder name; defaults to the first founder")
  .option("--json", "Print JSON instead of a table")
  .action(async (name: string | undefined, options: JsonOpt) => {
    const node = await buildSchema({ type: "person", ...(name !== undefined ? { name } : {}) });
    emit(options, node, () => formatSchema("person", node));
  });

entity
  .command("article")
  .requiredOption("--headline <text>", "Article headline")
  .requiredOption("--url <url>", "Canonical article URL")
  .requiredOption("--date-published <date>", "ISO date published")
  .requiredOption("--description <text>", "Short article description")
  .requiredOption("--passage <text>", "Citable passage (guardrail word count)")
  .option("--date-modified <date>", "ISO date modified")
  .option("--author <name>", "Founder name used as author")
  .option("--json", "Print JSON instead of a table")
  .action(
    async (options: {
      headline: string;
      url: string;
      datePublished: string;
      description: string;
      passage: string;
      dateModified?: string;
      author?: string;
    } & JsonOpt) => {
      const node = await buildSchema({
        type: "article",
        headline: options.headline,
        url: options.url,
        datePublished: options.datePublished,
        description: options.description,
        passage: options.passage,
        ...(options.dateModified !== undefined ? { dateModified: options.dateModified } : {}),
        ...(options.author !== undefined ? { author: options.author } : {}),
      });
      emit(options, node, () => formatSchema("article", node));
    },
  );

entity
  .command("faq")
  .requiredOption("--qa <path>", "Path to FAQ items JSON")
  .option("--url <url>", "Canonical FAQ page URL")
  .option("--json", "Print JSON instead of a table")
  .action(async (options: { qa: string; url?: string } & JsonOpt) => {
    const node = await buildSchema({
      type: "faq",
      qa: options.qa,
      ...(options.url !== undefined ? { url: options.url } : {}),
    });
    emit(options, node, () => formatSchema("faq", node));
  });

entity
  .command("graph")
  .option("--json", "Print JSON instead of a table")
  .action(async (options: JsonOpt) => {
    const config = await readConfig();
    const node = buildEntityGraphJsonLd(config.brand);
    emit(options, node, () => formatSchema("graph", node));
  });

program
  .command("prompts")
  .description("Print tracked buyer-intent prompts")
  .option("--json", "Print JSON instead of a table")
  .action(async (options: JsonOpt) => {
    const config = await readConfig();
    emit(options, config.trackedPrompts, () =>
      formatTable(
        ["#", "prompt"],
        config.trackedPrompts.map((prompt, index) => [index + 1, prompt]),
        { maxWidth: 88 },
      ),
    );
  });

program
  .command("guardrails")
  .description("Print the anti-spam publishing guardrails")
  .option("--json", "Print JSON instead of a table")
  .action(async (options: JsonOpt) => {
    const config = await readConfig();
    emit(options, config.guardrails, () =>
      formatKeyValues([
        ["autoPublish", config.guardrails.autoPublish],
        ["maxNewPagesPerDay", config.guardrails.maxNewPagesPerDay],
        ["maxPageFixesPerDay", config.guardrails.maxPageFixesPerDay],
        ["minPassageWords", config.guardrails.minPassageWords],
        ["maxPassageWords", config.guardrails.maxPassageWords],
      ]),
    );
  });

program
  .command("gsc")
  .description("Pull GSC query/page metrics and list decay plus striking-distance opportunities")
  .option("--csv <path>", "Exported GSC Performance CSV or JSON (no API required)")
  .option("--csv-prior <path>", "Optional prior-window CSV when the main file has no Date column")
  .option("--site-url <url>", "GSC property URL (or set GSC_SITE_URL)")
  .option("--end-date <yyyy-mm-dd>", "Inclusive end date (default: two days ago)")
  .option("--json", "Print JSON instead of a table")
  .action(
    async (options: { csv?: string; csvPrior?: string; siteUrl?: string; endDate?: string } & JsonOpt) => {
      const report = await loadGscReport({
        ...(options.csv !== undefined ? { csv: options.csv } : {}),
        ...(options.csvPrior !== undefined ? { csvPrior: options.csvPrior } : {}),
        ...(options.siteUrl !== undefined ? { siteUrl: options.siteUrl } : {}),
        ...(options.endDate !== undefined ? { endDate: options.endDate } : {}),
      });
      emit(options, report, () => formatGsc(report));
    },
  );

program
  .command("ga4")
  .description("Separate organic Google sessions from ChatGPT, Perplexity, Gemini, Claude, and Copilot referrals")
  .option("--csv <path>", "CSV with source, medium, sessions")
  .option("--json-file <path>", "JSON array or {rows:[...]}")
  .option("--property-id <id>", "GA4 property id (or set GA4_PROPERTY_ID)")
  .option("--json", "Print JSON instead of a table")
  .action(async (options: { csv?: string; jsonFile?: string; propertyId?: string } & JsonOpt) => {
    const report = await loadGa4Report({
      ...(options.csv !== undefined ? { csv: options.csv } : {}),
      ...(options.jsonFile !== undefined ? { json: options.jsonFile } : {}),
      ...(options.propertyId !== undefined ? { propertyId: options.propertyId } : {}),
    });
    emit(options, report, () => formatGa4(report));
  });

await run(program);

interface JsonOpt {
  json?: boolean;
}

interface SchemaInput {
  type: string;
  name?: string;
  headline?: string;
  url?: string;
  datePublished?: string;
  description?: string;
  passage?: string;
  dateModified?: string;
  author?: string;
  qa?: string;
}

async function buildSchema(input: SchemaInput): Promise<JsonLdNode> {
  const config = await readConfig();
  const type = input.type.trim().toLowerCase();
  if (type === "organization") {
    return buildOrganizationJsonLd(config.brand);
  }
  if (type === "person") {
    return buildPersonJsonLd(findFounder(config.brand, input.name), config.brand);
  }
  if (type === "article") {
    if (!input.headline || !input.url || !input.datePublished || !input.description || !input.passage) {
      throw new Error("schema --type article requires --headline, --url, --date-published, --description, and --passage.");
    }
    return buildArticleJsonLd({
      brand: config.brand,
      guardrails: config.guardrails,
      headline: input.headline,
      url: input.url,
      datePublished: input.datePublished,
      description: input.description,
      passage: input.passage,
      ...(input.dateModified !== undefined ? { dateModified: input.dateModified } : {}),
      ...(input.author !== undefined ? { authorName: input.author } : {}),
    });
  }
  if (type === "faq") {
    if (input.qa === undefined) {
      throw new Error("schema --type faq requires --qa <path>.");
    }
    return buildFaqPageJsonLd({
      brand: config.brand,
      guardrails: config.guardrails,
      items: await readFaqItems(input.qa),
      ...(input.url !== undefined ? { url: input.url } : {}),
    });
  }
  if (type === "graph") {
    return buildEntityGraphJsonLd(config.brand);
  }
  throw new Error(`Unknown schema type "${input.type}". Use organization, person, article, or faq.`);
}

async function routeBacklinkInput(path: string): Promise<{
  visibility?: string;
  candidates?: string;
  unlinked?: string;
}> {
  const absolute = resolve(path);
  const raw = await readFile(absolute, "utf8");
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (isVisibilityPayload(parsed)) {
      return { visibility: absolute };
    }
    return { candidates: absolute };
  }
  return { candidates: absolute };
}

function isVisibilityPayload(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return "shareOfVoice" in record || "current" in record || "runs" in record;
}

function emit(options: JsonOpt, value: unknown, table: () => string): void {
  if (wantsJson(options)) {
    printJson(value);
    return;
  }
  printText(table());
}

function wantsJson(options: JsonOpt): boolean {
  return options.json === true || program.opts<{ json?: boolean }>().json === true;
}

function formatAudit(report: TechnicalAuditReport): string {
  const blocks = [
    formatKeyValues([
      ["target", report.target],
      ["kind", report.kind],
      ["pages", report.summary.pages],
      ["critical", report.summary.critical],
      ["warning", report.summary.warning],
      ["pass", report.summary.pass],
      ["jsExecuted", report.jsExecuted],
    ]),
  ];
  for (const page of report.pages) {
    blocks.push("");
    blocks.push(`# ${page.finalUrl}  (${page.status})`);
    blocks.push(
      formatTable(
        ["sev", "id", "evidence", "after"],
        page.signals.map((signal) => [signal.severity, signal.id, signal.evidence, signal.after]),
        { maxWidth: 48 },
      ),
    );
  }
  return blocks.join("\n");
}

function formatFanout(report: FanoutReport): string {
  const rows = report.subqueries.map((item) => [
    item.coverage,
    item.query,
    item.wordCount ?? "",
    item.reason,
  ]);
  return [
    formatKeyValues([
      ["prompt", report.prompt],
      ["source", report.source.path],
      ["mode", report.mode],
      ["ANSWERED", report.summary.ANSWERED],
      ["PARTLY", report.summary.PARTLY],
      ["MISSING", report.summary.MISSING],
      ["patches", report.patches.length],
    ]),
    "",
    formatTable(["coverage", "sub-query", "words", "reason"], rows, { maxWidth: 56 }),
    "",
    report.antiScaledContent,
  ].join("\n");
}

function formatDailyLoop(report: DailyLoopReport): string {
  const lines = [
    formatKeyValues([
      ["date", report.date],
      ["branch", report.branch],
      ["autoPublish", report.autoPublish],
      ["mergedToMain", report.mergedToMain],
      ["newPage", report.newArticle?.title ?? "skipped"],
      ["fix", report.pageFix?.page ?? "skipped"],
      ["git", report.git.reason ?? (report.git.committed ? "committed" : "")],
      ["linear", report.linear.identifier ?? report.linear.reason ?? ""],
    ]),
  ];
  if (report.newArticle) {
    lines.push("", `# new article\n${report.newArticle.query}\n${report.newArticle.path}`);
  }
  if (report.pageFix) {
    lines.push("", `# page fix\n${report.pageFix.reason}\n${report.pageFix.path}`);
  }
  if (report.warnings.length > 0) {
    lines.push("", "# warnings", ...report.warnings.map((item) => `- ${item}`));
  }
  return lines.join("\n");
}

function formatVisibility(report: VisibilityReport): string {
  const sov = report.current.shareOfVoice;
  const mentionRows = report.current.results.map((item) => [
    item.engine,
    item.mention,
    item.hallucinationCount,
    item.competitorsMentioned.join(", "),
    item.prompt,
  ]);
  const listicleRows = report.current.topListicles.map((item) => [
    item.citations,
    item.kind,
    item.brandPresent ? "brand" : "gap",
    item.url,
  ]);
  return [
    formatKeyValues([
      ["mode", report.current.mode],
      ["engines", report.current.engines.join(", ")],
      ["prompts", sov.prompts],
      ["cited_with_link", sov.brand.citedWithLink],
      ["mentioned_unlinked", sov.brand.mentionedUnlinked],
      ["absent", sov.brand.absent],
      ["shareOfVoice", sov.brand.share],
      ["sovDelta", report.delta.shareOfVoiceChange],
      ["persistedTo", report.persistedTo ?? "not written"],
    ]),
    "",
    formatTable(["engine", "mention", "drift", "competitors", "prompt"], mentionRows, { maxWidth: 48 }),
    "",
    "# listicles winning citations",
    formatTable(["n", "kind", "brand", "url"], listicleRows, { maxWidth: 64 }),
  ].join("\n");
}

function formatBacklinks(report: BacklinkQueue): string {
  return [
    formatKeyValues([
      ["sendsEmail", report.sendsEmail],
      ["autoOutreach", report.autoOutreach],
      ["reviewRequired", report.reviewRequired],
      ["ingested", report.candidatesIngested],
      ["verified", report.verified.length],
      ["discarded", report.discarded.length],
      ["written", report.written ? `${report.written.json}` : "not written"],
    ]),
    "",
    "# verified (manual send only)",
    formatTable(
      ["source", "rel", "author", "title", "url"],
      report.verified.map((item) => [item.source, item.outboundRel, item.author ?? "", item.title, item.url]),
      { maxWidth: 48 },
    ),
    "",
    "# discarded",
    formatTable(
      ["reason", "status", "url", "detail"],
      report.discarded.map((item) => [item.reason, item.httpStatus, item.url, item.detail]),
      { maxWidth: 48 },
    ),
  ].join("\n");
}

function formatSchema(type: string, node: JsonLdNode): string {
  const sameAs = Array.isArray(node.sameAs) ? node.sameAs.map(String).join(" ") : "";
  return [
    formatKeyValues([
      ["type", String(node["@type"] ?? type)],
      ["name", typeof node.name === "string" ? node.name : ""],
      ["url", typeof node.url === "string" ? node.url : ""],
      ["sameAs", sameAs],
    ]),
    "",
    JSON.stringify(node, null, 2),
  ].join("\n");
}

function formatGsc(report: GscReport): string {
  return [
    formatKeyValues([
      ["source", report.source],
      ["rows", report.totals.rows],
      ["clicks", report.totals.clicks],
      ["impressions", report.totals.impressions],
      ["range", `${report.range.startDate} → ${report.range.endDate}`],
    ]),
    "",
    "# decay (>15% drop, 28d vs prior 28d)",
    formatTable(
      ["clicksΔ", "imprΔ", "page", "reason"],
      report.decayCandidates.map((item) => [
        pct(item.clickChange),
        pct(item.impressionChange),
        item.page,
        item.reason,
      ]),
    ),
    "",
    "# striking distance (pos 5–20)",
    formatTable(
      ["pos", "impr", "ctr", "query", "page"],
      report.strikingDistance.map((item) => [
        item.position.toFixed(1),
        item.impressions,
        pct(item.ctr),
        item.query,
        item.page ?? "",
      ]),
    ),
  ].join("\n");
}

function formatGa4(report: Ga4Report): string {
  return [
    formatKeyValues([
      ["source", report.source],
      ["sessions", report.totals.sessions],
      ["organicGoogle", report.organicGoogle.sessions],
      ["aiReferrals", report.aiReferrals.sessions],
      ["aiShare", report.aiReferrals.share],
    ]),
    "",
    formatTable(
      ["engine", "sessions"],
      Object.entries(report.aiReferrals.byEngine).map(([engine, sessions]) => [engine, sessions]),
    ),
  ].join("\n");
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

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
  if (!Array.isArray(parsed)) {
    throw new Error("FAQ payload must be a JSON array of {question, answer} objects.");
  }
  return parsed.map((item) => FaqItemSchema.parse(item));
}

