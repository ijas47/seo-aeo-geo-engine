import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { google } from "googleapis";
import { parseCsv, parseNumber } from "../lib/csv.js";
import { env, loadDotEnv } from "../lib/env.js";
import { createGoogleAuth, type GoogleAuthClient } from "../lib/google-auth.js";

export const GA4_SCOPES = ["https://www.googleapis.com/auth/analytics.readonly"];

export const AI_REFERRERS = [
  { id: "chatgpt", hosts: ["chatgpt.com", "chat.openai.com", "openai.com"] },
  { id: "perplexity", hosts: ["perplexity.ai"] },
  { id: "gemini", hosts: ["gemini.google.com", "bard.google.com"] },
  { id: "claude", hosts: ["claude.ai"] },
  { id: "copilot", hosts: ["copilot.microsoft.com", "bing.com"] },
] as const;

export type AiEngineId = (typeof AI_REFERRERS)[number]["id"];

export interface ReferralRow {
  source: string;
  medium: string;
  channel?: string;
  sessions: number;
}

export interface Ga4Report {
  source: "api" | "csv" | "json";
  propertyId?: string;
  pulledAt: string;
  range: { startDate: string; endDate: string };
  totals: { sessions: number };
  organicGoogle: { sessions: number; share: number };
  aiReferrals: {
    sessions: number;
    share: number;
    byEngine: Record<AiEngineId, number>;
  };
  other: { sessions: number; share: number };
  rows: ReferralRow[];
  warnings: string[];
}

export interface LoadGa4Options {
  csv?: string;
  json?: string;
  propertyId?: string;
  startDate?: string;
  endDate?: string;
}

export async function loadGa4Report(options: LoadGa4Options = {}): Promise<Ga4Report> {
  await loadDotEnv();
  const warnings: string[] = [];
  const endDate = options.endDate ?? env("GA4_END_DATE") ?? "today";
  const startDate = options.startDate ?? env("GA4_START_DATE") ?? "28daysAgo";
  const propertyId = options.propertyId ?? env("GA4_PROPERTY_ID");

  if (options.csv !== undefined) {
    const rows = await readReferralTable(options.csv);
    return buildReport({
      source: "csv",
      rows,
      startDate,
      endDate,
      warnings,
      ...(propertyId !== undefined ? { propertyId } : {}),
    });
  }
  if (options.json !== undefined) {
    const rows = await readReferralTable(options.json);
    return buildReport({
      source: "json",
      rows,
      startDate,
      endDate,
      warnings,
      ...(propertyId !== undefined ? { propertyId } : {}),
    });
  }

  const auth = await createGoogleAuth(GA4_SCOPES);
  if (!auth) {
    throw new Error(
      "GA4 credentials not found. Set GOOGLE_APPLICATION_CREDENTIALS or GOOGLE_SERVICE_ACCOUNT_JSON, or pass --csv / --json with source, medium, and sessions columns.",
    );
  }
  if (!propertyId) {
    throw new Error("GA4_PROPERTY_ID is required for API access (e.g. 123456789 or properties/123456789).");
  }

  const rows = await fetchGa4Referrals(auth, propertyId, startDate, endDate, warnings);
  return buildReport({ source: "api", rows, startDate, endDate, propertyId, warnings });
}

export function classifyReferral(row: ReferralRow): "organic-google" | AiEngineId | "other" {
  const source = row.source.toLowerCase();
  const medium = row.medium.toLowerCase();
  const haystack = `${source} ${row.channel ?? ""}`;

  for (const engine of AI_REFERRERS) {
    if (engine.hosts.some((host) => source.includes(host) || haystack.includes(host))) {
      return engine.id;
    }
  }

  const organic = medium === "organic" || medium === "organic-search";
  const google = source === "google" || source.startsWith("google.");
  if (organic && google && !source.includes("gemini")) {
    return "organic-google";
  }
  return "other";
}

async function fetchGa4Referrals(
  auth: GoogleAuthClient,
  propertyId: string,
  startDate: string,
  endDate: string,
  warnings: string[],
): Promise<ReferralRow[]> {
  const analyticsdata = google.analyticsdata({ version: "v1beta", auth });
  const property = propertyId.startsWith("properties/") ? propertyId : `properties/${propertyId}`;
  try {
    const response = await analyticsdata.properties.runReport({
      property,
      requestBody: {
        dateRanges: [{ startDate, endDate }],
        dimensions: [{ name: "sessionSource" }, { name: "sessionMedium" }, { name: "sessionDefaultChannelGroup" }],
        metrics: [{ name: "sessions" }],
        limit: "10000",
      },
    });
    return (response.data.rows ?? []).map((row) => {
      const values = row.dimensionValues ?? [];
      const metrics = row.metricValues ?? [];
      const channel = values[2]?.value;
      const mapped: ReferralRow = {
        source: values[0]?.value ?? "(direct)",
        medium: values[1]?.value ?? "(none)",
        sessions: Number(metrics[0]?.value ?? 0),
      };
      if (channel) {
        mapped.channel = channel;
      }
      return mapped;
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnings.push(`GA4 runReport failed: ${message}`);
    return [];
  }
}

function buildReport(input: {
  source: Ga4Report["source"];
  rows: ReferralRow[];
  startDate: string;
  endDate: string;
  propertyId?: string;
  warnings: string[];
}): Ga4Report {
  const byEngine: Record<AiEngineId, number> = {
    chatgpt: 0,
    perplexity: 0,
    gemini: 0,
    claude: 0,
    copilot: 0,
  };
  let organicGoogle = 0;
  let other = 0;
  let total = 0;

  for (const row of input.rows) {
    total += row.sessions;
    const kind = classifyReferral(row);
    if (kind === "organic-google") {
      organicGoogle += row.sessions;
    } else if (kind === "other") {
      other += row.sessions;
    } else {
      byEngine[kind] += row.sessions;
    }
  }

  const aiSessions = Object.values(byEngine).reduce((sum, value) => sum + value, 0);
  const share = (value: number): number => (total > 0 ? round(value / total, 4) : 0);

  const report: Ga4Report = {
    source: input.source,
    pulledAt: new Date().toISOString(),
    range: { startDate: input.startDate, endDate: input.endDate },
    totals: { sessions: total },
    organicGoogle: { sessions: organicGoogle, share: share(organicGoogle) },
    aiReferrals: { sessions: aiSessions, share: share(aiSessions), byEngine },
    other: { sessions: other, share: share(other) },
    rows: input.rows,
    warnings: input.warnings,
  };
  if (input.propertyId !== undefined) {
    report.propertyId = input.propertyId;
  }
  return report;
}

async function readReferralTable(path: string): Promise<ReferralRow[]> {
  const absolute = resolve(path);
  const raw = await readFile(absolute, "utf8");
  if (extname(absolute).toLowerCase() === ".json") {
    const parsed: unknown = JSON.parse(raw);
    const records = Array.isArray(parsed)
      ? parsed
      : parsed !== null && typeof parsed === "object" && Array.isArray((parsed as { rows?: unknown }).rows)
        ? (parsed as { rows: unknown[] }).rows
        : [];
    return records.map((item) => rowFromUnknown(item));
  }
  return parseCsv(raw).map((record) => ({
    source: record.source ?? record.referrer ?? "(direct)",
    medium: record.medium ?? "referral",
    ...(record.channel ? { channel: record.channel } : {}),
    sessions: parseNumber(record.sessions),
  }));
}

function rowFromUnknown(value: unknown): ReferralRow {
  if (value === null || typeof value !== "object") {
    return { source: "(direct)", medium: "(none)", sessions: 0 };
  }
  const record = value as Record<string, unknown>;
  const channel = record.channel;
  const row: ReferralRow = {
    source: String(record.source ?? record.referrer ?? "(direct)"),
    medium: String(record.medium ?? "referral"),
    sessions: parseNumber(record.sessions as string | number | undefined),
  };
  if (typeof channel === "string" && channel.length > 0) {
    row.channel = channel;
  }
  return row;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
