import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { google } from "googleapis";
import { parseCsv, parseNumber } from "../lib/csv.js";
import { loadDotEnv, env } from "../lib/env.js";
import { createGoogleAuth, type GoogleAuthClient } from "../lib/google-auth.js";

export const GSC_SCOPES = [
  "https://www.googleapis.com/auth/webmasters.readonly",
  "https://www.googleapis.com/auth/webmasters",
];

export interface GscRow {
  date?: string;
  query?: string;
  page?: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface PageWindowMetrics {
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface DecayCandidate {
  page: string;
  prior: PageWindowMetrics;
  recent: PageWindowMetrics;
  clickChange: number;
  impressionChange: number;
  reason: string;
  impact: number;
}

export interface StrikingDistanceOpportunity {
  query: string;
  page?: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  expectedCtr: number;
  missedClicks: number;
  reason: string;
}

export interface GscReport {
  source: "api" | "csv" | "json";
  siteUrl?: string;
  pulledAt: string;
  range: {
    startDate: string;
    endDate: string;
    recentStart: string;
    recentEnd: string;
    priorStart: string;
    priorEnd: string;
    monthsCovered: number;
  };
  totals: { clicks: number; impressions: number; rows: number };
  decayCandidates: DecayCandidate[];
  strikingDistance: StrikingDistanceOpportunity[];
  warnings: string[];
}

export interface LoadGscOptions {
  csv?: string;
  csvPrior?: string;
  json?: string;
  siteUrl?: string;
  endDate?: string;
  rowLimit?: number;
}

const DECAY_THRESHOLD = 0.15;
const STRIKING_MIN_POSITION = 5;
const STRIKING_MAX_POSITION = 20;
const STRIKING_MIN_IMPRESSIONS = 50;
const DECAY_MIN_PRIOR_IMPRESSIONS = 50;
const DECAY_MIN_PRIOR_CLICKS = 10;
const CTR_GAP = 0.85;

export async function loadGscReport(options: LoadGscOptions = {}): Promise<GscReport> {
  await loadDotEnv();
  const warnings: string[] = [];
  const endDate = options.endDate ?? env("GSC_END_DATE") ?? daysAgo(2);
  const windows = buildWindows(endDate);
  const siteUrl = options.siteUrl ?? env("GSC_SITE_URL");

  const csvPath = options.csv;
  const jsonPath = options.json;
  if (csvPath !== undefined) {
    const recent = await readTable(csvPath);
    const prior =
      options.csvPrior !== undefined ? await readTable(options.csvPrior) : undefined;
    return buildReport({
      source: extname(csvPath).toLowerCase() === ".json" ? "json" : "csv",
      rows: prior ? [...stampWindow(prior, "prior"), ...stampWindow(recent, "recent")] : recent,
      windows,
      warnings,
      ...(siteUrl !== undefined ? { siteUrl } : {}),
    });
  }
  if (jsonPath !== undefined) {
    const rows = await readTable(jsonPath);
    return buildReport({
      source: "json",
      rows,
      windows,
      warnings,
      ...(siteUrl !== undefined ? { siteUrl } : {}),
    });
  }

  const auth = await createGoogleAuth(GSC_SCOPES);
  if (!auth) {
    throw new Error(
      "Google Search Console credentials not found. Set GOOGLE_APPLICATION_CREDENTIALS, GSC_SERVICE_ACCOUNT_JSON, or GSC_OAUTH_* refresh tokens, or pass --csv <path> with an exported Performance CSV.",
    );
  }
  if (!siteUrl) {
    throw new Error("GSC_SITE_URL is required for API access (e.g. https://example.com/ or sc-domain:example.com).");
  }

  const rows = await fetchSearchAnalytics(auth, siteUrl, windows, options.rowLimit ?? 25_000, warnings);
  return buildReport({ source: "api", rows, windows, siteUrl, warnings });
}

export function expectedOrganicCtr(position: number): number {
  if (!Number.isFinite(position) || position <= 1) {
    return 0.28;
  }
  const table: Record<number, number> = {
    2: 0.15,
    3: 0.11,
    4: 0.08,
    5: 0.05,
    6: 0.04,
    7: 0.032,
    8: 0.026,
    9: 0.022,
    10: 0.02,
  };
  const rounded = Math.round(position);
  const fromTable = table[rounded];
  if (fromTable !== undefined) {
    return fromTable;
  }
  if (position > 10 && position <= 20) {
    return Math.max(0.006, 0.018 - (position - 10) * 0.0012);
  }
  return 0.005;
}

export function findDecayCandidates(rows: GscRow[], windows: DateWindows): DecayCandidate[] {
  const prior = aggregatePages(rowsInRange(rows, windows.priorStart, windows.priorEnd));
  const recent = aggregatePages(rowsInRange(rows, windows.recentStart, windows.recentEnd));
  const pages = new Set([...prior.keys(), ...recent.keys()]);
  const candidates: DecayCandidate[] = [];

  for (const page of pages) {
    const priorMetrics = prior.get(page) ?? emptyPage(page);
    const recentMetrics = recent.get(page) ?? emptyPage(page);
    if (
      priorMetrics.impressions < DECAY_MIN_PRIOR_IMPRESSIONS &&
      priorMetrics.clicks < DECAY_MIN_PRIOR_CLICKS
    ) {
      continue;
    }
    const clickChange = relativeChange(recentMetrics.clicks, priorMetrics.clicks);
    const impressionChange = relativeChange(recentMetrics.impressions, priorMetrics.impressions);
    if (clickChange > -DECAY_THRESHOLD && impressionChange > -DECAY_THRESHOLD) {
      continue;
    }
    const reasons: string[] = [];
    if (clickChange <= -DECAY_THRESHOLD) {
      reasons.push(`clicks ${pct(clickChange)} vs prior 28 days`);
    }
    if (impressionChange <= -DECAY_THRESHOLD) {
      reasons.push(`impressions ${pct(impressionChange)} vs prior 28 days`);
    }
    const impact =
      priorMetrics.impressions *
      Math.max(0, -Math.min(clickChange, impressionChange));
    candidates.push({
      page,
      prior: priorMetrics,
      recent: recentMetrics,
      clickChange,
      impressionChange,
      reason: reasons.join("; "),
      impact,
    });
  }

  return candidates.sort((a, b) => b.impact - a.impact);
}

export function findStrikingDistance(rows: GscRow[], windows: DateWindows): StrikingDistanceOpportunity[] {
  const recent = rowsInRange(rows, windows.recentStart, windows.recentEnd);
  const usable = recent.length > 0 ? recent : rows;
  const grouped = new Map<string, GscRow>();
  for (const row of usable) {
    const query = row.query?.trim();
    if (!query) {
      continue;
    }
    const key = `${query}\t${row.page ?? ""}`;
    const current = grouped.get(key);
    grouped.set(key, current ? mergeRow(current, row) : { ...row, query });
  }

  const opportunities: StrikingDistanceOpportunity[] = [];
  for (const row of grouped.values()) {
    const query = row.query;
    if (query === undefined) {
      continue;
    }
    if (row.position < STRIKING_MIN_POSITION || row.position > STRIKING_MAX_POSITION) {
      continue;
    }
    if (row.impressions < STRIKING_MIN_IMPRESSIONS) {
      continue;
    }
    const expected = expectedOrganicCtr(row.position);
    const ctr = row.ctr > 0 ? row.ctr : row.impressions > 0 ? row.clicks / row.impressions : 0;
    if (ctr >= expected * CTR_GAP) {
      continue;
    }
    const missedClicks = Math.max(0, expected * row.impressions - row.clicks);
    const opportunity: StrikingDistanceOpportunity = {
      query,
      clicks: row.clicks,
      impressions: row.impressions,
      ctr,
      position: round(row.position, 2),
      expectedCtr: round(expected, 4),
      missedClicks: round(missedClicks, 1),
      reason: `Position ${round(row.position, 1)} (5–20) with ${row.impressions} impressions and CTR ${pct(ctr)} below the ${pct(expected)} benchmark.`,
    };
    if (row.page !== undefined && row.page.length > 0) {
      opportunity.page = row.page;
    }
    opportunities.push(opportunity);
  }

  return opportunities.sort((a, b) => b.missedClicks - a.missedClicks);
}

export interface DateWindows {
  startDate: string;
  endDate: string;
  recentStart: string;
  recentEnd: string;
  priorStart: string;
  priorEnd: string;
  monthsCovered: number;
}

export function buildWindows(endDate: string): DateWindows {
  const end = parseIsoDate(endDate);
  const recentEnd = end;
  const recentStart = addDays(end, -27);
  const priorEnd = addDays(recentStart, -1);
  const priorStart = addDays(priorEnd, -27);
  const startDate = addMonths(end, -16);
  return {
    startDate: formatIsoDate(startDate),
    endDate: formatIsoDate(end),
    recentStart: formatIsoDate(recentStart),
    recentEnd: formatIsoDate(recentEnd),
    priorStart: formatIsoDate(priorStart),
    priorEnd: formatIsoDate(priorEnd),
    monthsCovered: 16,
  };
}

function buildReport(input: {
  source: GscReport["source"];
  rows: GscRow[];
  windows: DateWindows;
  siteUrl?: string;
  warnings: string[];
}): GscReport {
  const dated = input.rows.filter((row) => row.date !== undefined);
  const coverageStart = dated.length > 0 ? dated.reduce((min, row) => (row.date! < min ? row.date! : min), dated[0]!.date!) : input.windows.startDate;
  const coverageEnd = dated.length > 0 ? dated.reduce((max, row) => (row.date! > max ? row.date! : max), dated[0]!.date!) : input.windows.endDate;
  if (dated.length === 0) {
    input.warnings.push(
      "Rows have no Date column. Decay uses --csv-prior if provided; otherwise decay needs dated rows or the GSC API.",
    );
  }

  const decayCandidates = findDecayCandidates(input.rows, input.windows);
  const strikingDistance = findStrikingDistance(input.rows, input.windows);
  const totals = input.rows.reduce(
    (acc, row) => {
      acc.clicks += row.clicks;
      acc.impressions += row.impressions;
      acc.rows += 1;
      return acc;
    },
    { clicks: 0, impressions: 0, rows: 0 },
  );

  const report: GscReport = {
    source: input.source,
    pulledAt: new Date().toISOString(),
    range: {
      ...input.windows,
      startDate: coverageStart,
      endDate: coverageEnd,
      monthsCovered: monthsBetween(coverageStart, coverageEnd),
    },
    totals,
    decayCandidates,
    strikingDistance,
    warnings: input.warnings,
  };
  if (input.siteUrl !== undefined) {
    report.siteUrl = input.siteUrl;
  }
  return report;
}

async function fetchSearchAnalytics(
  auth: GoogleAuthClient,
  siteUrl: string,
  windows: DateWindows,
  rowLimit: number,
  warnings: string[],
): Promise<GscRow[]> {
  const searchconsole = google.searchconsole({ version: "v1", auth });
  const queries: Array<{ dimensions: string[]; startDate: string; endDate: string }> = [
    { dimensions: ["query"], startDate: windows.startDate, endDate: windows.endDate },
    { dimensions: ["page"], startDate: windows.startDate, endDate: windows.endDate },
    { dimensions: ["date", "page"], startDate: windows.priorStart, endDate: windows.recentEnd },
    { dimensions: ["query", "page"], startDate: windows.recentStart, endDate: windows.recentEnd },
  ];

  const rows: GscRow[] = [];
  for (const query of queries) {
    try {
      const batch = await paginateQuery(searchconsole, siteUrl, query, rowLimit);
      rows.push(...batch);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`GSC query ${query.dimensions.join("+")} failed: ${message}`);
    }
  }
  return rows;
}

async function paginateQuery(
  searchconsole: ReturnType<typeof google.searchconsole>,
  siteUrl: string,
  query: { dimensions: string[]; startDate: string; endDate: string },
  rowLimit: number,
): Promise<GscRow[]> {
  const rows: GscRow[] = [];
  let startRow = 0;
  const pageSize = Math.min(25_000, rowLimit);
  while (rows.length < rowLimit) {
    const response = await searchconsole.searchanalytics.query({
      siteUrl,
      requestBody: {
        startDate: query.startDate,
        endDate: query.endDate,
        dimensions: query.dimensions,
        rowLimit: pageSize,
        startRow,
        dataState: "final",
      },
    });
    const batch = (response.data.rows ?? []).map((row) => mapApiRow(row, query.dimensions));
    rows.push(...batch);
    if (batch.length < pageSize) {
      break;
    }
    startRow += pageSize;
  }
  return rows.slice(0, rowLimit);
}

function mapApiRow(
  row: { keys?: string[] | null; clicks?: number | null; impressions?: number | null; ctr?: number | null; position?: number | null },
  dimensions: string[],
): GscRow {
  const keys = row.keys ?? [];
  const mapped: GscRow = {
    clicks: row.clicks ?? 0,
    impressions: row.impressions ?? 0,
    ctr: row.ctr ?? 0,
    position: row.position ?? 0,
  };
  for (let index = 0; index < dimensions.length; index += 1) {
    const dimension = dimensions[index];
    const value = keys[index];
    if (dimension === undefined || value === undefined) {
      continue;
    }
    if (dimension === "query") {
      mapped.query = value;
    } else if (dimension === "page") {
      mapped.page = value;
    } else if (dimension === "date") {
      mapped.date = value;
    }
  }
  return mapped;
}

async function readTable(path: string): Promise<GscRow[]> {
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
  return parseCsv(raw).map((record) => rowFromRecord(record));
}

function rowFromUnknown(value: unknown): GscRow {
  if (value === null || typeof value !== "object") {
    return { clicks: 0, impressions: 0, ctr: 0, position: 0 };
  }
  return rowFromRecord(value as Record<string, unknown>);
}

function rowFromRecord(record: Record<string, unknown>): GscRow {
  const clicks = parseNumber(asString(record.clicks));
  const impressions = parseNumber(asString(record.impressions));
  const ctrRaw = parseNumber(asString(record.ctr));
  const ctr = ctrRaw > 1 ? ctrRaw / 100 : ctrRaw;
  const row: GscRow = {
    clicks,
    impressions,
    ctr: ctr > 0 ? ctr : impressions > 0 ? clicks / impressions : 0,
    position: parseNumber(asString(record.position)),
  };
  const query = asString(record.query);
  const page = asString(record.page);
  const date = asString(record.date);
  if (query) {
    row.query = query;
  }
  if (page) {
    row.page = page;
  }
  if (date) {
    row.date = date.slice(0, 10);
  }
  return row;
}

function asString(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  return String(value);
}

function stampWindow(rows: GscRow[], which: "prior" | "recent"): GscRow[] {
  const windows = buildWindows(daysAgo(2));
  const date = which === "prior" ? windows.priorStart : windows.recentStart;
  return rows.map((row) => ({ ...row, date: row.date ?? date }));
}

function rowsInRange(rows: GscRow[], start: string, end: string): GscRow[] {
  const dated = rows.filter((row) => row.date !== undefined);
  if (dated.length === 0) {
    return [];
  }
  return dated.filter((row) => row.date! >= start && row.date! <= end);
}

function aggregatePages(rows: GscRow[]): Map<string, PageWindowMetrics> {
  const map = new Map<string, PageWindowMetrics>();
  for (const row of rows) {
    const page = row.page?.trim();
    if (!page) {
      continue;
    }
    const current = map.get(page) ?? emptyPage(page);
    const nextClicks = current.clicks + row.clicks;
    const nextImpressions = current.impressions + row.impressions;
    const weightedPosition =
      nextImpressions > 0
        ? (current.position * current.impressions + row.position * row.impressions) / nextImpressions
        : row.position;
    map.set(page, {
      page,
      clicks: nextClicks,
      impressions: nextImpressions,
      ctr: nextImpressions > 0 ? nextClicks / nextImpressions : 0,
      position: weightedPosition,
    });
  }
  return map;
}

function emptyPage(page: string): PageWindowMetrics {
  return { page, clicks: 0, impressions: 0, ctr: 0, position: 0 };
}

function mergeRow(a: GscRow, b: GscRow): GscRow {
  const impressions = a.impressions + b.impressions;
  const clicks = a.clicks + b.clicks;
  const merged: GscRow = {
    clicks,
    impressions,
    ctr: impressions > 0 ? clicks / impressions : 0,
    position: impressions > 0 ? (a.position * a.impressions + b.position * b.impressions) / impressions : b.position,
  };
  const query = a.query ?? b.query;
  if (query !== undefined) {
    merged.query = query;
  }
  const page = a.page ?? b.page;
  if (page !== undefined) {
    merged.page = page;
  }
  const date = a.date ?? b.date;
  if (date !== undefined) {
    merged.date = date;
  }
  return merged;
}

function relativeChange(recent: number, prior: number): number {
  if (prior === 0) {
    return recent > 0 ? 1 : 0;
  }
  return (recent - prior) / prior;
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function daysAgo(days: number): string {
  return formatIsoDate(addDays(new Date(), -days));
}

function addDays(date: Date, days: number): Date {
  const copy = new Date(date.getTime());
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy;
}

function addMonths(date: Date, months: number): Date {
  const copy = new Date(date.getTime());
  copy.setUTCMonth(copy.getUTCMonth() + months);
  return copy;
}

function parseIsoDate(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return new Date(`${value}T00:00:00Z`);
  }
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

function formatIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function monthsBetween(start: string, end: string): number {
  const a = parseIsoDate(start);
  const b = parseIsoDate(end);
  const months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  return Math.max(1, months);
}
