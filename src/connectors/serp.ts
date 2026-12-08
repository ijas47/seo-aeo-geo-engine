import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseCsv, parseNumber } from "../lib/csv.js";
import { env, loadDotEnv } from "../lib/env.js";

export interface SerpKeyword {
  keyword: string;
  volume: number;
  difficulty?: number;
  intent?: string;
  position?: number;
  url?: string;
  peopleAlsoAsk: string[];
  related: string[];
}

export interface SerpReport {
  source: "serpapi" | "dataforseo" | "csv";
  pulledAt: string;
  keywords: SerpKeyword[];
  warnings: string[];
}

export interface LoadSerpOptions {
  csv?: string;
  seeds?: string[];
  limit?: number;
}

export async function loadSerpReport(options: LoadSerpOptions = {}): Promise<SerpReport> {
  await loadDotEnv();
  const warnings: string[] = [];
  const limit = options.limit ?? 20;

  if (options.csv !== undefined) {
    return {
      source: "csv",
      pulledAt: new Date().toISOString(),
      keywords: (await readSerpCsv(options.csv)).slice(0, limit),
      warnings,
    };
  }

  const seeds = options.seeds ?? [];
  const serpKey = env("SERPAPI_API_KEY");
  if (serpKey && seeds.length > 0) {
    const keywords: SerpKeyword[] = [];
    for (const seed of seeds.slice(0, limit)) {
      try {
        keywords.push(await fetchSerpApi(seed, serpKey));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`SerpAPI skipped for "${seed}": ${message}`);
        keywords.push({ keyword: seed, volume: 0, peopleAlsoAsk: [], related: [] });
      }
    }
    return { source: "serpapi", pulledAt: new Date().toISOString(), keywords, warnings };
  }

  const login = env("DATAFORSEO_LOGIN");
  const password = env("DATAFORSEO_PASSWORD");
  if (login && password && seeds.length > 0) {
    try {
      const keywords = await fetchDataForSeo(seeds.slice(0, limit), login, password);
      return { source: "dataforseo", pulledAt: new Date().toISOString(), keywords, warnings };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`DataForSEO skipped: ${message}`);
    }
  }

  if (seeds.length > 0) {
    warnings.push(
      "No SERPAPI_API_KEY or DataForSEO credentials. Using seed keywords only. Pass --serp-csv for volumes.",
    );
    return {
      source: "csv",
      pulledAt: new Date().toISOString(),
      keywords: seeds.slice(0, limit).map((keyword) => ({
        keyword,
        volume: 0,
        peopleAlsoAsk: [],
        related: [],
      })),
      warnings,
    };
  }

  throw new Error(
    "No SERP data. Pass --serp-csv, set SERPAPI_API_KEY, or provide seed keywords from trackedPrompts.",
  );
}

async function readSerpCsv(path: string): Promise<SerpKeyword[]> {
  const raw = await readFile(resolve(path), "utf8");
  return parseCsv(raw).map((row) => {
    const keyword = row.keyword || row.query || "";
    const paa = (row.people_also_ask || row.paa || "")
      .split("|")
      .map((item) => item.trim())
      .filter(Boolean);
    const related = (row.related || "")
      .split("|")
      .map((item) => item.trim())
      .filter(Boolean);
    const item: SerpKeyword = {
      keyword,
      volume: parseNumber(row.volume),
      peopleAlsoAsk: paa,
      related,
    };
    if (row.difficulty) {
      item.difficulty = parseNumber(row.difficulty);
    }
    if (row.intent) {
      item.intent = row.intent;
    }
    if (row.position) {
      item.position = parseNumber(row.position);
    }
    const url = row.page || row.url;
    if (url) {
      item.url = url;
    }
    return item;
  }).filter((item) => item.keyword.length > 0);
}

async function fetchSerpApi(keyword: string, apiKey: string): Promise<SerpKeyword> {
  const url = new URL("https://serpapi.com/search.json");
  url.searchParams.set("engine", "google");
  url.searchParams.set("q", keyword);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("num", "10");
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const json = (await response.json()) as {
    organic_results?: Array<{ link?: string; position?: number }>;
    related_questions?: Array<{ question?: string }>;
    related_searches?: Array<{ query?: string }>;
    search_information?: { total_results?: number };
  };
  const first = json.organic_results?.[0];
  const item: SerpKeyword = {
    keyword,
    volume: json.search_information?.total_results ?? 0,
    peopleAlsoAsk: (json.related_questions ?? [])
      .map((row) => row.question ?? "")
      .filter((row) => row.length > 0),
    related: (json.related_searches ?? [])
      .map((row) => row.query ?? "")
      .filter((row) => row.length > 0),
  };
  if (typeof first?.position === "number") {
    item.position = first.position;
  }
  if (first?.link) {
    item.url = first.link;
  }
  return item;
}

async function fetchDataForSeo(
  seeds: string[],
  login: string,
  password: string,
): Promise<SerpKeyword[]> {
  const auth = Buffer.from(`${login}:${password}`).toString("base64");
  const response = await fetch("https://api.dataforseo.com/v3/keywords_data/google_ads/search_volume/live", {
    method: "POST",
    headers: {
      authorization: `Basic ${auth}`,
      "content-type": "application/json",
    },
    body: JSON.stringify([{ keywords: seeds, language_code: "en" }]),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
  const json = (await response.json()) as {
    tasks?: Array<{
      result?: Array<{
        keyword?: string;
        search_volume?: number;
        competition?: number;
      }>;
    }>;
  };
  const rows = json.tasks?.[0]?.result ?? [];
  return rows
    .map((row) => {
      const item: SerpKeyword = {
        keyword: row.keyword ?? "",
        volume: row.search_volume ?? 0,
        peopleAlsoAsk: [],
        related: [],
      };
      if (typeof row.competition === "number") {
        item.difficulty = Math.round(row.competition * 100);
      }
      return item;
    })
    .filter((item) => item.keyword.length > 0);
}
