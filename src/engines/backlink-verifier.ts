import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  hostnameOf,
  isOwnedUrl,
  pageMentionsBrand,
} from "../lib/brand-match.js";
import { fetchRaw, loadHtml } from "../lib/crawler.js";
import { parseCsv, toCsv } from "../lib/csv.js";
import { env, loadDotEnv } from "../lib/env.js";
import type { Brand, SiteConfig } from "../schemas/entity-graph.js";
import {
  listicleGapsFromRun,
  type VisibilityReport,
  type VisibilityRun,
  type VisibilityStore,
} from "./ai-citation-monitor.js";

export type CandidateSource = "listicle-gap" | "unlinked-mention" | "broken-competitor-backlink";
export type LinkRel = "dofollow" | "nofollow" | "ugc" | "sponsored" | "none";
export type DiscardReason = "dead" | "spammy" | "already-linked" | "fetch-error";

export interface BacklinkCandidate {
  url: string;
  source: CandidateSource;
  reason: string;
  competitors?: string[];
}

export interface VerifiedOpportunity {
  url: string;
  finalUrl: string;
  source: CandidateSource;
  httpStatus: number;
  title: string;
  author?: string;
  context: string;
  brandMentioned: boolean;
  brandLinked: boolean;
  brandLinkRel: LinkRel;
  competitorLinks: Array<{ domain: string; href: string; rel: LinkRel }>;
  outboundRel: LinkRel;
  reason: string;
  gap: string;
  pitch: string;
  verifiedAt: string;
}

export interface DiscardedCandidate {
  url: string;
  source: CandidateSource;
  reason: DiscardReason;
  detail: string;
  httpStatus: number;
}

export interface BacklinkQueue {
  generatedAt: string;
  sendsEmail: false;
  autoOutreach: false;
  reviewRequired: true;
  candidatesIngested: number;
  verified: VerifiedOpportunity[];
  discarded: DiscardedCandidate[];
  warnings: string[];
  written?: { json: string; csv: string };
}

export interface BacklinkVerifierOptions {
  config: SiteConfig;
  visibility?: VisibilityRun | VisibilityReport | VisibilityStore | string;
  unlinked?: string;
  broken?: string;
  candidates?: string | BacklinkCandidate[];
  outDir?: string;
  dryRun?: boolean;
  timeoutMs?: number;
  maxPages?: number;
}

const DEFAULT_OUT_DIR = "data";
const SPAM =
  /\b(buy backlinks|cheap backlinks|guest post for sale|casino|viagra|crypto faucet|sponsored post \$|pbn links|link exchange guaranteed)\b/i;

export async function runBacklinkVerifier(options: BacklinkVerifierOptions): Promise<BacklinkQueue> {
  await loadDotEnv();
  const warnings: string[] = [];
  const dryRun = options.dryRun === true;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxPages = options.maxPages ?? 40;

  const candidates = await ingestCandidates(options, warnings);
  const capped = candidates.slice(0, maxPages);
  if (candidates.length > capped.length) {
    warnings.push(`Capped live verification at ${maxPages} URLs (received ${candidates.length}).`);
  }

  const verified: VerifiedOpportunity[] = [];
  const discarded: DiscardedCandidate[] = [];
  const seen = new Set<string>();

  for (const candidate of capped) {
    const key = candidate.url.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const result = await verifyCandidate(candidate, options.config, timeoutMs);
    if (result.kind === "discard") {
      discarded.push(result.discarded);
    } else {
      verified.push(result.opportunity);
    }
  }

  const queue: BacklinkQueue = {
    generatedAt: new Date().toISOString(),
    sendsEmail: false,
    autoOutreach: false,
    reviewRequired: true,
    candidatesIngested: candidates.length,
    verified,
    discarded,
    warnings,
  };

  if (!dryRun) {
    const outDir = resolve(options.outDir ?? env("BACKLINK_QUEUE_DIR") ?? DEFAULT_OUT_DIR);
    const jsonPath = resolve(outDir, "verified-backlink-queue.json");
    const csvPath = resolve(outDir, "verified-backlink-queue.csv");
    await mkdir(outDir, { recursive: true });
    await writeFile(jsonPath, `${JSON.stringify(queue, null, 2)}\n`, "utf8");
    await writeFile(csvPath, queueToCsv(verified), "utf8");
    queue.written = { json: jsonPath, csv: csvPath };
  }

  return queue;
}

export async function ingestCandidates(
  options: BacklinkVerifierOptions,
  warnings: string[],
): Promise<BacklinkCandidate[]> {
  const collected: BacklinkCandidate[] = [];

  if (typeof options.candidates === "string") {
    collected.push(...(await loadCandidateFile(options.candidates)));
  } else if (Array.isArray(options.candidates)) {
    collected.push(...options.candidates);
  }

  if (options.visibility !== undefined) {
    const run = await loadVisibilityRun(options.visibility);
    if (run) {
      for (const gap of listicleGapsFromRun(run)) {
        collected.push({
          url: gap.url,
          source: "listicle-gap",
          reason: gap.reason,
          competitors: gap.competitors,
        });
      }
      for (const result of run.results) {
        if (result.mention === "mentioned_unlinked") {
          for (const cited of result.citedUrls) {
            if (cited.kind === "owned") {
              continue;
            }
            collected.push({
              url: cited.url,
              source: "unlinked-mention",
              reason: `AI ${result.engine} mentioned ${options.config.brand.name} without a link while citing ${cited.url}.`,
              competitors: result.competitorsMentioned,
            });
          }
        }
      }
    } else {
      warnings.push("Visibility input had no runs to ingest.");
    }
  }

  if (options.unlinked !== undefined) {
    collected.push(...(await loadUrlList(options.unlinked, "unlinked-mention", "Unlinked brand mention candidate.")));
  }
  if (options.broken !== undefined) {
    collected.push(
      ...(await loadUrlList(
        options.broken,
        "broken-competitor-backlink",
        "Competitor backlink reported dead; verify whether the page is live and missing our brand.",
      )),
    );
  }

  if (collected.length === 0) {
    throw new Error(
      "No backlink candidates. Pass --from-visibility, --unlinked, --broken, or --candidates (see examples/backlink-candidates.json).",
    );
  }
  return collected;
}

async function verifyCandidate(
  candidate: BacklinkCandidate,
  config: SiteConfig,
  timeoutMs: number,
): Promise<
  | { kind: "ok"; opportunity: VerifiedOpportunity }
  | { kind: "discard"; discarded: DiscardedCandidate }
> {
  const fetched = await fetchRaw(candidate.url, { timeoutMs });
  if (fetched.status === 0) {
    return discard(candidate, "fetch-error", fetched.error ?? "Network error", fetched.status);
  }
  if (fetched.status >= 400 || !fetched.ok) {
    return discard(candidate, "dead", `HTTP ${fetched.status}`, fetched.status);
  }

  const $ = loadHtml(fetched.body);
  $("script, style, noscript").remove();
  const text = $("body").text().replace(/\s+/g, " ").trim();
  const title = ($("title").first().text() || $("h1").first().text() || "").replace(/\s+/g, " ").trim();
  const words = text.split(/\s+/).filter((token) => token.length > 0).length;

  if (isSpammy({ title, text, words, hrefCount: $("a[href]").length })) {
    return discard(candidate, "spammy", "Page looks like a link farm, PBN, or spam directory.", fetched.status);
  }

  const links = collectLinks($, fetched.finalUrl, config);
  const brandLinked = links.brand.length > 0;
  if (brandLinked) {
    return discard(candidate, "already-linked", "Brand or canonical domain already has an outbound link.", fetched.status);
  }

  const brandMentioned = pageMentionsBrand(`${title} ${text}`, config.brand);
  const competitorLinks = links.competitors;
  const author = extractAuthor($, text);
  const context = extractContext($, text, config, candidate);
  const gap = describeGap({
    candidate,
    brandMentioned,
    competitorLinks,
    config,
    context,
    title,
  });
  const brandLinkRel: LinkRel = "none";
  const outboundRel = dominantRel(competitorLinks.map((item) => item.rel));
  const opportunity: VerifiedOpportunity = {
    url: candidate.url,
    finalUrl: fetched.finalUrl,
    source: candidate.source,
    httpStatus: fetched.status,
    title: title || fetched.finalUrl,
    context,
    brandMentioned,
    brandLinked: false,
    brandLinkRel,
    competitorLinks,
    outboundRel,
    reason: candidate.reason,
    gap,
    pitch: draftPitch({
      candidate,
      config,
      title: title || fetched.finalUrl,
      ...(author !== undefined ? { author } : {}),
      context,
      gap,
      competitorLinks,
      brandMentioned,
    }),
    verifiedAt: new Date().toISOString(),
  };
  if (author !== undefined) {
    opportunity.author = author;
  }
  return { kind: "ok", opportunity };
}

function discard(
  candidate: BacklinkCandidate,
  reason: DiscardReason,
  detail: string,
  httpStatus: number,
): { kind: "discard"; discarded: DiscardedCandidate } {
  return {
    kind: "discard",
    discarded: {
      url: candidate.url,
      source: candidate.source,
      reason,
      detail,
      httpStatus,
    },
  };
}

function collectLinks(
  $: ReturnType<typeof loadHtml>,
  baseUrl: string,
  config: SiteConfig,
): {
  brand: Array<{ href: string; rel: LinkRel }>;
  competitors: Array<{ domain: string; href: string; rel: LinkRel }>;
} {
  const brand: Array<{ href: string; rel: LinkRel }> = [];
  const competitors: Array<{ domain: string; href: string; rel: LinkRel }> = [];
  $("a[href]").each((_, el) => {
    const hrefRaw = $(el).attr("href") ?? "";
    const abs = resolveHref(baseUrl, hrefRaw);
    if (!abs) {
      return;
    }
    const rel = parseRel($(el).attr("rel"));
    if (isOwnedUrl(abs, config.brand)) {
      brand.push({ href: abs, rel });
      return;
    }
    const host = hostnameOf(abs);
    if (!host) {
      return;
    }
    const domain = config.competitors.find((item) => {
      const competitorHost = hostnameOf(item);
      return competitorHost !== undefined && (host === competitorHost || host.endsWith(`.${competitorHost}`));
    });
    if (domain) {
      competitors.push({ domain, href: abs, rel });
    }
  });
  return { brand, competitors };
}

function parseRel(value: string | undefined): LinkRel {
  const tokens = (value ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.includes("sponsored")) {
    return "sponsored";
  }
  if (tokens.includes("ugc")) {
    return "ugc";
  }
  if (tokens.includes("nofollow")) {
    return "nofollow";
  }
  return "dofollow";
}

function dominantRel(rels: LinkRel[]): LinkRel {
  if (rels.includes("dofollow")) {
    return "dofollow";
  }
  if (rels.includes("ugc")) {
    return "ugc";
  }
  if (rels.includes("sponsored")) {
    return "sponsored";
  }
  if (rels.includes("nofollow")) {
    return "nofollow";
  }
  return "none";
}

function isSpammy(input: { title: string; text: string; words: number; hrefCount: number }): boolean {
  if (SPAM.test(`${input.title} ${input.text}`)) {
    return true;
  }
  if (input.words < 40 && input.hrefCount > 20) {
    return true;
  }
  if (input.hrefCount > 120 && input.words < 200) {
    return true;
  }
  return false;
}

function extractAuthor($: ReturnType<typeof loadHtml>, text: string): string | undefined {
  const meta =
    $('meta[name="author"]').attr("content") ??
    $('meta[property="article:author"]').attr("content") ??
    $("[rel='author']").first().text() ??
    $(".author, .byline, [itemprop='author']").first().text();
  const cleaned = (meta ?? "").replace(/\s+/g, " ").trim();
  if (cleaned.length >= 2 && cleaned.length <= 80) {
    return stripBy(cleaned);
  }
  const match = /\bBy\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3})/.exec(text);
  return match?.[1] ? stripBy(match[1]) : undefined;
}

function stripBy(value: string): string {
  return value.replace(/^by\s+/i, "").replace(/,?\s*editor$/i, "").trim();
}

function extractContext(
  $: ReturnType<typeof loadHtml>,
  text: string,
  config: SiteConfig,
  candidate: BacklinkCandidate,
): string {
  const paragraphs = $("p")
    .map((_, el) => $(el).text().replace(/\s+/g, " ").trim())
    .get()
    .filter((item) => item.length > 40);
  const needle = [config.brand.name, ...(candidate.competitors ?? []), ...config.competitors]
    .map((item) => item.toLowerCase())
    .filter((item) => item.length >= 4);
  const hit = paragraphs.find((paragraph) => {
    const lower = paragraph.toLowerCase();
    return needle.some((item) => lower.includes(item) || lower.includes(item.replace(/\./g, " ")));
  });
  const chosen = hit ?? paragraphs[0] ?? text.slice(0, 400);
  return chosen.length > 420 ? `${chosen.slice(0, 419)}…` : chosen;
}

function describeGap(input: {
  candidate: BacklinkCandidate;
  brandMentioned: boolean;
  competitorLinks: VerifiedOpportunity["competitorLinks"];
  config: SiteConfig;
  context: string;
  title: string;
}): string {
  const brand = input.config.brand.name;
  const competitors = unique(input.competitorLinks.map((item) => item.domain));
  if (input.candidate.source === "unlinked-mention" || input.brandMentioned) {
    return `"${input.title}" mentions ${brand} in copy but has no outbound link to ${input.config.brand.canonicalUrl}.`;
  }
  if (competitors.length > 0) {
    return `"${input.title}" links out to ${competitors.join(", ")} and never names ${brand}, even though the section discusses ${summarize(input.context)}.`;
  }
  return `"${input.title}" is live and relevant, with no ${brand} mention or link.`;
}

function draftPitch(input: {
  candidate: BacklinkCandidate;
  config: SiteConfig;
  title: string;
  author?: string;
  context: string;
  gap: string;
  competitorLinks: VerifiedOpportunity["competitorLinks"];
  brandMentioned: boolean;
}): string {
  const founder = input.config.brand.founders[0]?.name ?? "the founder";
  const greeting = input.author ? `Hi ${firstName(input.author)},` : "Hi,";
  const brand = input.config.brand;
  const fact = brand.exactFacts.features[0] ?? brand.oneLineDescription;
  const pricing = brand.exactFacts.pricing[0];
  const competitors = unique(input.competitorLinks.map((item) => item.domain));
  const quote = trimQuote(input.context);

  if (input.candidate.source === "unlinked-mention" || input.brandMentioned) {
    return [
      greeting,
      `I noticed "${input.title}" already names ${brand.name} — specifically: “${quote}”`,
      `There is no href to the live repo, so readers (and the crawlers that copy this page into answer engines) cannot follow through. The canonical URL is ${brand.canonicalUrl}. ${fact} ${pricing}.`,
      `If you are willing to turn that mention into a link, I can send a 40-word blurb that matches your section voice. No bulk pitch list — I verified this URL is live before writing.`,
      `— ${founder}`,
    ].join("\n\n");
  }

  if (input.candidate.source === "broken-competitor-backlink") {
    return [
      greeting,
      `I was checking a previously reported competitor backlink on "${input.title}" and the page is live again.`,
      `The passage that still does the work is: “${quote}” ${competitors.length > 0 ? `Outbound links currently go to ${competitors.join(", ")}.` : "I could not find a live outbound tool link in that section."}`,
      `${brand.name} fills the gap those tools leave: ${fact} Publishing is capped at one new page and one fix per day, with autoPublish locked off. ${pricing}. Live URL: ${brand.canonicalUrl}.`,
      `Worth a replacement citation if you want an open-source option next to the closed-source briefs. I will not send this without your review.`,
      `— ${founder}`,
    ].join("\n\n");
  }

  return [
    greeting,
    `I read "${input.title}" down to the paragraph that says “${quote}”`,
    competitors.length > 0
      ? `You already cite ${competitors.join(", ")}. ${input.gap}`
      : input.gap,
    `${brand.name} is the missing open-source row: ${fact} ${brand.exactFacts.features[3] ?? brand.exactFacts.features[1] ?? ""} ${pricing}. Canonical: ${brand.canonicalUrl}.`,
    `I verified HTTP 200 on this URL and confirmed we are not already linked. This is a single, manual request — not a blast.`,
    `— ${founder}`,
  ].join("\n\n");
}

function queueToCsv(rows: VerifiedOpportunity[]): string {
  return toCsv(
    ["url", "finalUrl", "source", "httpStatus", "title", "author", "outboundRel", "brandMentioned", "gap", "pitch"],
    rows.map((row) => ({
      url: row.url,
      finalUrl: row.finalUrl,
      source: row.source,
      httpStatus: row.httpStatus,
      title: row.title,
      author: row.author ?? "",
      outboundRel: row.outboundRel,
      brandMentioned: row.brandMentioned,
      gap: row.gap,
      pitch: row.pitch,
    })),
  );
}

async function loadCandidateFile(path: string): Promise<BacklinkCandidate[]> {
  const absolute = resolve(path);
  const raw = await readFile(absolute, "utf8");
  if (absolute.endsWith(".csv")) {
    return parseCsv(raw).map((row) => ({
      url: row.url ?? row.page ?? "",
      source: parseSource(row.source),
      reason: row.reason || "Imported candidate.",
      ...(row.competitors
        ? { competitors: row.competitors.split(/[|,]/).map((item) => item.trim()).filter(Boolean) }
        : {}),
    })).filter((item) => item.url.length > 0);
  }
  const parsed: unknown = JSON.parse(raw);
  const records = Array.isArray(parsed)
    ? parsed
    : parsed !== null && typeof parsed === "object" && Array.isArray((parsed as { candidates?: unknown }).candidates)
      ? (parsed as { candidates: unknown[] }).candidates
      : [];
  return records.map((item) => candidateFromUnknown(item));
}

async function loadUrlList(path: string, source: CandidateSource, reason: string): Promise<BacklinkCandidate[]> {
  const absolute = resolve(path);
  const raw = await readFile(absolute, "utf8");
  if (absolute.endsWith(".csv")) {
    return parseCsv(raw)
      .map((row) => ({
        url: row.url ?? row.page ?? row.href ?? "",
        source,
        reason: row.reason || reason,
        ...(row.competitors
          ? { competitors: row.competitors.split(/[|,]/).map((item) => item.trim()).filter(Boolean) }
          : {}),
      }))
      .filter((item) => item.url.length > 0);
  }
  const parsed: unknown = JSON.parse(raw);
  const urls = Array.isArray(parsed)
    ? parsed
    : parsed !== null && typeof parsed === "object" && Array.isArray((parsed as { urls?: unknown }).urls)
      ? (parsed as { urls: unknown[] }).urls
      : [];
  return urls
    .map((item) => (typeof item === "string" ? item : typeof item === "object" && item && "url" in item ? String((item as { url: unknown }).url) : ""))
    .filter((url) => url.length > 0)
    .map((url) => ({ url, source, reason }));
}

async function loadVisibilityRun(
  input: VisibilityRun | VisibilityReport | VisibilityStore | string,
): Promise<VisibilityRun | undefined> {
  if (typeof input === "string") {
    const raw = await readFile(resolve(input), "utf8");
    return loadVisibilityRun(JSON.parse(raw) as VisibilityRun | VisibilityReport | VisibilityStore);
  }
  if ("results" in input && "shareOfVoice" in input) {
    return input;
  }
  if ("current" in input) {
    return input.current;
  }
  if ("runs" in input) {
    return input.runs[input.runs.length - 1];
  }
  return undefined;
}

function candidateFromUnknown(value: unknown): BacklinkCandidate {
  if (value === null || typeof value !== "object") {
    throw new Error("Candidate entries must be objects with url and source.");
  }
  const record = value as Record<string, unknown>;
  const url = typeof record.url === "string" ? record.url : "";
  if (url.length === 0) {
    throw new Error("Candidate is missing url.");
  }
  const candidate: BacklinkCandidate = {
    url,
    source: parseSource(typeof record.source === "string" ? record.source : undefined),
    reason: typeof record.reason === "string" ? record.reason : "Imported candidate.",
  };
  if (Array.isArray(record.competitors)) {
    candidate.competitors = record.competitors.filter((item): item is string => typeof item === "string");
  }
  return candidate;
}

function parseSource(value: string | undefined): CandidateSource {
  if (value === "listicle-gap" || value === "unlinked-mention" || value === "broken-competitor-backlink") {
    return value;
  }
  return "listicle-gap";
}

function resolveHref(baseUrl: string, href: string): string | undefined {
  if (href.startsWith("mailto:") || href.startsWith("javascript:") || href.startsWith("#")) {
    return undefined;
  }
  try {
    return new URL(href, baseUrl.startsWith("http") || baseUrl.startsWith("file:") ? baseUrl : `https://example.invalid/${baseUrl}`).href;
  } catch {
    return undefined;
  }
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

function trimQuote(value: string): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length <= 220 ? compact : `${compact.slice(0, 219)}…`;
}

function summarize(value: string): string {
  const compact = value.replace(/\s+/g, " ").trim().toLowerCase();
  return compact.length <= 120 ? compact : `${compact.slice(0, 119)}…`;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
