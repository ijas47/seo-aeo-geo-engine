import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fetchRaw, loadHtml } from "../lib/crawler.js";
import { parseCsv } from "../lib/csv.js";
import { hostnameOf } from "../lib/brand-match.js";
import { writeTextFile } from "../lib/store.js";
import type { SiteConfig } from "../schemas/entity-graph.js";
import { runBacklinkVerifier, type BacklinkQueue } from "./backlink-verifier.js";
import {
  type BacklinkTactic,
  type PitchRecord,
  upsertPitch,
} from "./pitch-tracker.js";

export interface TacticAsset {
  kind: BacklinkTactic;
  path: string;
  title: string;
  body: string;
}

export interface TacticReport {
  tactic: BacklinkTactic;
  verified?: BacklinkQueue;
  pitches: PitchRecord[];
  assets: TacticAsset[];
  warnings: string[];
}

export async function runBacklinkTactic(options: {
  config: SiteConfig;
  tactic: BacklinkTactic;
  input?: string;
  visibility?: string;
  unlinked?: string;
  broken?: string;
  dryRun?: boolean;
}): Promise<TacticReport> {
  const warnings: string[] = [];
  switch (options.tactic) {
    case "mentions":
    case "roundup":
    case "dead-resource":
    case "competitor":
      return verifyLane(options, warnings);
    case "recover":
      return recoverOwnLinks(options, warnings);
    case "outdated":
      return outdatedAdvice(options, warnings);
    case "tool":
      return assetBrief(options, "tool", toolBody(options.config));
    case "template":
      return assetBrief(options, "template", templateBody(options.config));
    case "research":
      return assetBrief(options, "research", researchBody(options.config));
    case "journalist":
      return journalistLane(options, warnings);
    case "visual":
      return assetBrief(options, "visual", visualBody(options.config));
    case "video":
      return assetBrief(options, "video", videoBody(options.config));
    default:
      throw new Error(`Unknown tactic ${options.tactic as string}`);
  }
}

async function verifyLane(
  options: {
    config: SiteConfig;
    tactic: BacklinkTactic;
    input?: string;
    visibility?: string;
    unlinked?: string;
    broken?: string;
    dryRun?: boolean;
  },
  warnings: string[],
): Promise<TacticReport> {
  const unlinked = options.unlinked ?? (options.tactic === "mentions" ? options.input : undefined);
  const broken = options.broken ?? (options.tactic === "dead-resource" ? options.input : undefined);
  const verified = await runBacklinkVerifier({
    config: options.config,
    ...(options.dryRun === true ? { dryRun: true } : {}),
    ...(options.visibility !== undefined ? { visibility: options.visibility } : {}),
    ...(unlinked !== undefined ? { unlinked } : {}),
    ...(broken !== undefined ? { broken } : {}),
    ...(options.input !== undefined && options.tactic === "roundup" ? { visibility: options.input } : {}),
    ...(options.input !== undefined && options.tactic === "competitor" ? { candidates: options.input } : {}),
  });
  warnings.push(...verified.warnings);
  const pitches: PitchRecord[] = [];
  if (!options.dryRun) {
    for (const item of verified.verified) {
      const domain = hostnameOf(item.url);
      pitches.push(
        await upsertPitch({
          tactic: options.tactic,
          sourceUrl: item.url,
          targetUrl: options.config.brand.canonicalUrl,
          reason: `${item.gap} · ${linkWhy(item.context, options.config)}`,
          draft: item.pitch,
          recovered: false,
          status: "ready",
          ...(domain !== undefined ? { referringDomain: domain } : {}),
          ...(item.author !== undefined ? { contact: item.author } : {}),
        }),
      );
    }
  }
  return { tactic: options.tactic, verified, pitches, assets: [], warnings };
}

async function recoverOwnLinks(
  options: { config: SiteConfig; input?: string; dryRun?: boolean },
  warnings: string[],
): Promise<TacticReport> {
  if (!options.input) {
    throw new Error("recover needs --input CSV with old_url,source_page");
  }
  const rows = parseCsv(await readFile(resolve(options.input), "utf8"));
  const pitches: PitchRecord[] = [];
  const assets: TacticAsset[] = [];
  const redirects: string[] = ["# Recovered-link redirect map", "", "| Old URL | Status | Action |", "| --- | --- | --- |"];
  for (const row of rows) {
    const oldUrl = row.old_url || row.page || "";
    const source = row.source_page || row.referrer || "";
    if (!oldUrl) {
      continue;
    }
    const fetched = await fetchRaw(oldUrl).catch(() => undefined);
    const status = fetched?.status ?? 0;
    const dead = status === 0 || status >= 400;
    const action = dead
      ? `301 to best current match (${options.config.brand.canonicalUrl})`
      : "Live; no redirect";
    redirects.push(`| ${oldUrl} | ${status} | ${action} |`);
    if (dead && !options.dryRun) {
      const domain = hostnameOf(source || oldUrl);
      pitches.push(
        await upsertPitch({
          tactic: "recover",
          sourceUrl: source || oldUrl,
          targetUrl: oldUrl,
          reason: `Own destination HTTP ${status}. Restore or redirect; do not send a pitch.`,
          draft: `Restore ${oldUrl} or 301 it to the page that still answers the same job. Count as a recovered link, not a new one.`,
          recovered: true,
          status: "ready",
          ...(domain !== undefined ? { referringDomain: domain } : {}),
        }),
      );
    }
  }
  const path = options.dryRun
    ? "content/assets/recovered-redirects.md"
    : await writeTextFile("content/assets/recovered-redirects.md", redirects.join("\n"));
  assets.push({ kind: "recover", path, title: "Recovered redirect map", body: redirects.join("\n") });
  if (rows.length === 0) {
    warnings.push("No old URLs in the recover CSV.");
  }
  return { tactic: "recover", pitches, assets, warnings };
}

async function outdatedAdvice(
  options: { config: SiteConfig; input?: string; dryRun?: boolean },
  warnings: string[],
): Promise<TacticReport> {
  if (!options.input) {
    throw new Error("outdated needs --input with a guide URL (one per line or CSV page column).");
  }
  const urls = await readUrlList(options.input);
  const pitches: PitchRecord[] = [];
  for (const url of urls) {
    const fetched = await fetchRaw(url);
    if (!fetched.ok) {
      warnings.push(`${url} HTTP ${fetched.status}`);
      continue;
    }
    const $ = loadHtml(fetched.body);
    const text = $("p, li").text();
    const hits = options.config.brand.exactFacts.pricing
      .concat(options.config.brand.exactFacts.features)
      .filter((fact) => !text.toLowerCase().includes(fact.toLowerCase().slice(0, 24)));
    if (hits.length === 0) {
      continue;
    }
    const draft = `I read ${url}. A few instructions no longer match our current facts (${hits[0]}). Here is the smallest correction, with the live page as evidence. This is not a product pitch.`;
    if (!options.dryRun) {
      const domain = hostnameOf(url);
      pitches.push(
        await upsertPitch({
          tactic: "outdated",
          sourceUrl: url,
          targetUrl: options.config.brand.canonicalUrl,
          reason: `Possible stale advice vs exactFacts: ${hits[0]}`,
          draft,
          recovered: false,
          status: "draft",
          ...(domain !== undefined ? { referringDomain: domain } : {}),
        }),
      );
    }
  }
  return { tactic: "outdated", pitches, assets: [], warnings };
}

async function journalistLane(
  options: { config: SiteConfig; input?: string; dryRun?: boolean },
  warnings: string[],
): Promise<TacticReport> {
  if (!options.input) {
    throw new Error("journalist needs --input JSON array of {request, deadline, rules}.");
  }
  const parsed = JSON.parse(await readFile(resolve(options.input), "utf8")) as Array<{
    request?: string;
    deadline?: string;
    rules?: string;
  }>;
  const pitches: PitchRecord[] = [];
  const founder = options.config.brand.founders[0];
  for (const item of parsed) {
    const request = item.request ?? "";
    if (request.length < 8) {
      continue;
    }
    const relevant = /\b(seo|aeo|geo|citation|backlink|search)\b/i.test(request);
    if (!relevant) {
      warnings.push(`Skipped journalist request (no matching experience): ${request.slice(0, 80)}`);
      continue;
    }
    const draft = [
      `Answer first: ${options.config.brand.oneLineDescription}`,
      `Example: ${options.config.brand.exactFacts.features[0]}`,
      `Source: ${founder?.name ?? "founder"}, ${founder?.role ?? "Founder"}.`,
      item.deadline ? `Deadline noted: ${item.deadline}` : "",
      item.rules ?? "",
      "No invented customers or quotes.",
    ].join("\n");
    if (!options.dryRun) {
      pitches.push(
        await upsertPitch({
          tactic: "journalist",
          sourceUrl: "journalist-request",
          targetUrl: options.config.brand.canonicalUrl,
          reason: request.slice(0, 180),
          draft,
          recovered: false,
          status: "draft",
        }),
      );
    }
  }
  return { tactic: "journalist", pitches, assets: [], warnings };
}

async function assetBrief(
  options: { config: SiteConfig; dryRun?: boolean },
  kind: BacklinkTactic,
  body: string,
): Promise<TacticReport> {
  const path = `content/assets/${kind}-brief.md`;
  const written = options.dryRun ? path : await writeTextFile(path, body);
  const pitches = options.dryRun
    ? []
    : [
        await upsertPitch({
          tactic: kind,
          sourceUrl: path,
          targetUrl: options.config.brand.canonicalUrl,
          reason: `Asset brief for ${kind}. Validate the need before building.`,
          draft: body.slice(0, 500),
          recovered: false,
          status: "draft",
        }),
      ];
  return {
    tactic: kind,
    pitches,
    assets: [{ kind, path: written, title: `${kind} brief`, body }],
    warnings: [],
  };
}

function linkWhy(context: string, config: SiteConfig): string {
  if (/template/i.test(context)) {
    return "They linked a template; offer ours only if it completes the same step.";
  }
  if (/tool|calculator/i.test(context)) {
    return "They linked a tool; a small free utility is the match.";
  }
  if (/best|roundup|vs /i.test(context)) {
    return "Roundup: add a reader need we uniquely cover.";
  }
  return `Match the nearby sentence to a real ${config.brand.name} resource.`;
}

function toolBody(config: SiteConfig): string {
  return `# Small tool worth recommending

Find a guide where readers must calculate or check something by hand.
Check existing free tools first. Build the smallest version that solves one missing case.
Publish at a stable URL. Test awkward inputs and a phone layout.
Pitch the exact paragraph where the tool helps. Do not claim it has earned links.

Brand facts you may cite:
${config.brand.exactFacts.features.map((item) => `- ${item}`).join("\n")}
`;
}

function templateBody(config: SiteConfig): string {
  return `# Template people can actually use

Task: a buyer-repeatable artifact (outreach note, FAQ block, JSON-LD snippet).
Include blank fields, one labeled fictional example, and short instructions.
Do not invent legal rights. Preview without a download wall.
Offer it only to publishers whose instructions it completes.

Facts:
${config.brand.exactFacts.pricing.map((item) => `- ${item}`).join("\n")}
`;
}

function researchBody(config: SiteConfig): string {
  return `# Checkable number (do not invent)

Question that matters to buyers.
Use only a dataset you are allowed to publish in aggregate.
Define sample, period, and exclusions BEFORE counting.
Check the headline number a second way.
Publish method + limits next to the result.
If you have no dataset, stop. Do not fabricate a percentage.

Brand: ${config.brand.name}
`;
}

function visualBody(config: SiteConfig): string {
  return `# Diagram for one guide section

Ask the author first. Use their steps, not extra claims.
Labels must stay readable on a phone.
Offer source credit. Do not require a ranking link in exchange.

\`\`\`mermaid
flowchart TD
  A[Buyer query] --> B[Fan-out sub-queries]
  B --> C[Patch existing URL]
  C --> D[QA]
  D --> E[Publish + Linear Done]
\`\`\`

${config.brand.oneLineDescription}
`;
}

function videoBody(config: SiteConfig): string {
  return `# Screen recording for one step

Propose one focused demo. After the author agrees:
- Script and shot list from real product behavior
- Hide private data
- Disclose the commercial connection
- Optional source credit, no invented endorsement

Brand: ${config.brand.name}
`;
}

async function readUrlList(path: string): Promise<string[]> {
  const raw = await readFile(resolve(path), "utf8");
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.map(String).filter((item) => /^https?:/i.test(item));
    }
  }
  if (trimmed.includes(",")) {
    return parseCsv(raw)
      .map((row) => row.page || row.url || "")
      .filter((item) => /^https?:/i.test(item));
  }
  return trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^https?:/i.test(line));
}
