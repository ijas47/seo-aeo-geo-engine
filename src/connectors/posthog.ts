import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseCsv, parseNumber } from "../lib/csv.js";
import { env, loadDotEnv } from "../lib/env.js";

export interface ConversionRow {
  path: string;
  conversions: number;
  visitors: number;
  event?: string;
}

export interface ConversionReport {
  source: "posthog" | "csv";
  pulledAt: string;
  event: string;
  rows: ConversionRow[];
  topPaths: ConversionRow[];
  warnings: string[];
}

export interface LoadConversionOptions {
  csv?: string;
  event?: string;
  limit?: number;
}

export async function loadConversionReport(
  options: LoadConversionOptions = {},
): Promise<ConversionReport> {
  await loadDotEnv();
  const warnings: string[] = [];
  const event = options.event ?? env("POSTHOG_CONVERSION_EVENT") ?? "conversion";
  const limit = options.limit ?? 20;

  if (options.csv !== undefined) {
    const rows = await readConversionCsv(options.csv);
    return wrap("csv", event, rows, limit, warnings);
  }

  const key = env("POSTHOG_API_KEY") ?? env("POSTHOG_PERSONAL_API_KEY");
  const project = env("POSTHOG_PROJECT_ID");
  const host = (env("POSTHOG_HOST") ?? "https://us.i.posthog.com").replace(/\/$/, "");
  if (key && project) {
    try {
      const rows = await fetchPosthog(host, project, key, event);
      return wrap("posthog", event, rows, limit, warnings);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`PostHog skipped: ${message}`);
    }
  }

  throw new Error(
    "No conversion data. Pass --csv or set POSTHOG_API_KEY and POSTHOG_PROJECT_ID.",
  );
}

function wrap(
  source: ConversionReport["source"],
  event: string,
  rows: ConversionRow[],
  limit: number,
  warnings: string[],
): ConversionReport {
  const sorted = [...rows].sort((a, b) => b.conversions - a.conversions);
  return {
    source,
    pulledAt: new Date().toISOString(),
    event,
    rows: sorted,
    topPaths: sorted.slice(0, limit),
    warnings,
  };
}

async function readConversionCsv(path: string): Promise<ConversionRow[]> {
  const raw = await readFile(resolve(path), "utf8");
  return parseCsv(raw)
    .map((row) => {
      const item: ConversionRow = {
        path: row.page || row.path || "",
        conversions: parseNumber(row.conversions),
        visitors: parseNumber(row.visitors),
      };
      if (row.event) {
        item.event = row.event;
      }
      return item;
    })
    .filter((row) => row.path.length > 0);
}

async function fetchPosthog(
  host: string,
  projectId: string,
  apiKey: string,
  event: string,
): Promise<ConversionRow[]> {
  const hogql = `
    SELECT
      properties.$pathname AS path,
      countIf(event = '${event.replace(/'/g, "")}') AS conversions,
      uniqExact(distinct_id) AS visitors
    FROM events
    WHERE timestamp > now() - INTERVAL 28 DAY
    GROUP BY path
    ORDER BY conversions DESC
    LIMIT 50
  `;
  const response = await fetch(`${host}/api/projects/${projectId}/query`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ query: { kind: "HogQLQuery", query: hogql } }),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
  const json = (await response.json()) as { results?: Array<[string, number, number]> };
  return (json.results ?? [])
    .map(([path, conversions, visitors]) => ({
      path: path || "/",
      conversions: Number(conversions) || 0,
      visitors: Number(visitors) || 0,
      event,
    }))
    .filter((row) => row.path.length > 0);
}
