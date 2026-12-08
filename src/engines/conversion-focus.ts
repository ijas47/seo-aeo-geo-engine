import { loadConversionReport, type ConversionReport } from "../connectors/posthog.js";
import type { SiteConfig } from "../schemas/entity-graph.js";

export interface ConversionFocus {
  conversions: ConversionReport;
  themes: string[];
  boostKeywords: string[];
  instruction: string;
}

export async function runConversionFocus(options: {
  config: SiteConfig;
  csv?: string;
  event?: string;
}): Promise<ConversionFocus> {
  const conversions = await loadConversionReport({
    ...(options.csv !== undefined ? { csv: options.csv } : {}),
    ...(options.event !== undefined ? { event: options.event } : {}),
  });
  const themes = conversions.topPaths
    .slice(0, 8)
    .map((row) => themeFromPath(row.path))
    .filter((item, index, all) => item.length > 0 && all.indexOf(item) === index);
  const boostKeywords = options.config.trackedPrompts.filter((prompt) =>
    themes.some((theme) => prompt.toLowerCase().includes(theme.toLowerCase())),
  );
  return {
    conversions,
    themes,
    boostKeywords,
    instruction:
      themes.length > 0
        ? `Prioritize keywords and audits that look like converting pages: ${themes.join(", ")}.`
        : "No converting paths yet. Keep painkiller queries until PostHog records a conversion event.",
  };
}

export function conversionBoost(keyword: string, themes: string[]): number {
  const lower = keyword.toLowerCase();
  return themes.some((theme) => lower.includes(theme.toLowerCase())) ? 40 : 0;
}

function themeFromPath(path: string): string {
  const slug = path.split("/").filter(Boolean).pop() ?? "";
  return slug.replace(/[-_]+/g, " ").replace(/\.(html|md)$/i, "").trim();
}
