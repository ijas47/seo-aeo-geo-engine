import { loadGscReport, type GscReport } from "../connectors/gsc.js";
import { createLinearIssue } from "../connectors/linear.js";
import { loadSerpReport, type SerpKeyword } from "../connectors/serp.js";
import { conversionBoost, runConversionFocus } from "./conversion-focus.js";
import { isPainkillerQuery, isVanityQuery } from "./daily-loop.js";
import type { SiteConfig } from "../schemas/entity-graph.js";

export interface KeywordOpportunity {
  keyword: string;
  volume: number;
  gscPosition?: number;
  gscClicks?: number;
  conversionBoost: number;
  score: number;
  intent: string;
  peopleAlsoAsk: string[];
  reason: string;
  linear?: { identifier?: string; url?: string; skipped?: boolean; reason?: string };
}

export interface OpportunityReport {
  generatedAt: string;
  weekly: true;
  opportunities: KeywordOpportunity[];
  warnings: string[];
}

export async function runOpportunityResearch(options: {
  config: SiteConfig;
  serpCsv?: string;
  gscCsv?: string;
  conversionCsv?: string;
  limit?: number;
  dryRun?: boolean;
  skipLinear?: boolean;
}): Promise<OpportunityReport> {
  const warnings: string[] = [];
  const limit = options.limit ?? 10;
  const serp = await loadSerpReport({
    ...(options.serpCsv !== undefined ? { csv: options.serpCsv } : {}),
    seeds: options.config.trackedPrompts.slice(0, 20),
    limit: 30,
  });
  warnings.push(...serp.warnings);

  let gsc: GscReport | undefined;
  try {
    gsc = await loadGscReport({
      ...(options.gscCsv !== undefined ? { csv: options.gscCsv } : {}),
    });
  } catch (error) {
    warnings.push(`GSC skipped: ${error instanceof Error ? error.message : String(error)}`);
  }

  let themes: string[] = [];
  try {
    const focus = await runConversionFocus({
      config: options.config,
      ...(options.conversionCsv !== undefined ? { csv: options.conversionCsv } : {}),
    });
    themes = focus.themes;
    warnings.push(...focus.conversions.warnings);
  } catch (error) {
    warnings.push(`Conversions skipped: ${error instanceof Error ? error.message : String(error)}`);
  }

  const scored = scoreKeywords(serp.keywords, gsc, themes, options.config)
    .slice(0, limit);

  if (!options.dryRun && options.skipLinear !== true) {
    for (const item of scored) {
      const created = await createLinearIssue({
        lane: "seo-write",
        title: item.keyword,
        description: ticketBody(item),
      });
      item.linear = {
        skipped: created.skipped,
        ...(created.identifier !== undefined ? { identifier: created.identifier } : {}),
        ...(created.url !== undefined ? { url: created.url } : {}),
        ...(created.reason !== undefined ? { reason: created.reason } : {}),
      };
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    weekly: true,
    opportunities: scored,
    warnings,
  };
}

function scoreKeywords(
  serp: SerpKeyword[],
  gsc: GscReport | undefined,
  themes: string[],
  config: SiteConfig,
): KeywordOpportunity[] {
  const map = new Map<string, KeywordOpportunity>();
  const consider = (keyword: string, extra: Partial<KeywordOpportunity> & { reason: string; score: number }) => {
    if (!isPainkillerQuery(keyword) || isVanityQuery(keyword, config.brand.name)) {
      return;
    }
    const key = keyword.toLowerCase();
    const boost = conversionBoost(keyword, themes);
    const current = map.get(key);
    const next: KeywordOpportunity = {
      keyword,
      volume: extra.volume ?? 0,
      conversionBoost: boost,
      score: extra.score + boost,
      intent: extra.intent ?? "informational",
      peopleAlsoAsk: extra.peopleAlsoAsk ?? [],
      reason: extra.reason,
      ...(extra.gscPosition !== undefined ? { gscPosition: extra.gscPosition } : {}),
      ...(extra.gscClicks !== undefined ? { gscClicks: extra.gscClicks } : {}),
    };
    if (!current || next.score > current.score) {
      map.set(key, next);
    }
  };

  for (const row of serp) {
    consider(row.keyword, {
      volume: row.volume,
      score: 10 + Math.min(row.volume / 100, 30) - (row.difficulty ?? 0) / 10,
      intent: row.intent ?? "informational",
      peopleAlsoAsk: row.peopleAlsoAsk,
      reason: "SERP seed with buyer intent",
      ...(row.position !== undefined ? { gscPosition: row.position } : {}),
    });
  }
  for (const hit of gsc?.strikingDistance ?? []) {
    consider(hit.query, {
      volume: hit.impressions,
      score: 50 + hit.missedClicks,
      intent: "striking-distance",
      peopleAlsoAsk: [],
      reason: hit.reason,
      gscPosition: hit.position,
      gscClicks: hit.clicks,
    });
  }
  return [...map.values()].sort((a, b) => b.score - a.score);
}

function ticketBody(item: KeywordOpportunity): string {
  return [
    `## Keyword`,
    item.keyword,
    "",
    `Score: ${item.score.toFixed(1)} · Volume/impressions: ${item.volume} · Intent: ${item.intent}`,
    item.gscPosition !== undefined ? `GSC position: ${item.gscPosition}` : "",
    item.conversionBoost > 0 ? `Conversion boost: +${item.conversionBoost} (matches a converting path theme)` : "",
    "",
    `Reason: ${item.reason}`,
    "",
    "## Writer instructions",
    "1. Run `geo-engine brief --keyword \"" + item.keyword + "\"`",
    "2. Write with `geo-engine write --keyword \"" + item.keyword + "\"`",
    "3. QA with `geo-engine qa --file <draft>` until it passes (7th-grade, no slop, exactFacts, image, CTA)",
    "4. Do not publish until QA passes. Then `geo-engine publish --file <draft>` and mark this ticket Done.",
    "",
    item.peopleAlsoAsk.length > 0 ? `People also ask:\n${item.peopleAlsoAsk.map((q) => `- ${q}`).join("\n")}` : "",
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}
