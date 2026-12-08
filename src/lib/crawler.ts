import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as cheerio from "cheerio";

export const CRAWLER_USER_AGENT =
  "SEO-AEO-GEO-Engine/0.1 (+https://github.com/ijas47/seo-aeo-geo-engine; raw-html; no-js)";

export const AI_CRAWLERS = [
  { id: "gptbot", name: "GPTBot" },
  { id: "claudebot", name: "ClaudeBot" },
  { id: "perplexitybot", name: "PerplexityBot" },
  { id: "google-extended", name: "Google-Extended" },
  { id: "oai-searchbot", name: "OAI-SearchBot" },
] as const;

export type AiCrawlerName = (typeof AI_CRAWLERS)[number]["name"];

export interface RawFetch {
  requestUrl: string;
  finalUrl: string;
  status: number;
  ok: boolean;
  redirected: boolean;
  contentType: string;
  headers: Record<string, string>;
  body: string;
  bytes: number;
  local: boolean;
  jsExecuted: false;
  error?: string;
}

export interface RobotsRule {
  allow: boolean;
  path: string;
}

export interface RobotsGroup {
  userAgents: string[];
  rules: RobotsRule[];
}

export interface RobotsFile {
  groups: RobotsGroup[];
  raw: string;
}

export interface RobotsAccess {
  fetched: boolean;
  status?: number;
  url: string;
  file?: RobotsFile;
  error?: string;
}

const DEFAULT_TIMEOUT_MS = 15_000;

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

export function parseRobotsTxt(raw: string): RobotsFile {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | undefined;

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (line.length === 0) {
      continue;
    }
    const colon = line.indexOf(":");
    if (colon === -1) {
      continue;
    }
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === "user-agent") {
      const agent = value.toLowerCase();
      if (current && current.rules.length === 0) {
        current.userAgents.push(agent);
      } else {
        current = { userAgents: [agent], rules: [] };
        groups.push(current);
      }
      continue;
    }

    if (!current) {
      continue;
    }
    if (key === "allow") {
      current.rules.push({ allow: true, path: value });
    } else if (key === "disallow") {
      current.rules.push({ allow: false, path: value });
    }
  }

  return { groups, raw };
}

export function isBotAllowed(file: RobotsFile, bot: string, path: string): boolean {
  const needle = bot.toLowerCase();
  const specific = file.groups.filter((group) => group.userAgents.includes(needle));
  const groups = specific.length > 0
    ? specific
    : file.groups.filter((group) => group.userAgents.includes("*"));

  if (groups.length === 0) {
    return true;
  }

  return groups.every((group) => pathAllowed(group, path));
}

export async function fetchRaw(
  target: string,
  options: { timeoutMs?: number; userAgent?: string } = {},
): Promise<RawFetch> {
  if (!isHttpUrl(target)) {
    return readLocal(target);
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const userAgent = options.userAgent ?? CRAWLER_USER_AGENT;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(target, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml,text/plain;q=0.9,*/*;q=0.8",
        "user-agent": userAgent,
      },
    });
    const body = await response.text();
    return {
      requestUrl: target,
      finalUrl: response.url || target,
      status: response.status,
      ok: response.ok,
      redirected: response.redirected || response.url !== target,
      contentType: response.headers.get("content-type") ?? "",
      headers: flattenHeaders(response.headers),
      body,
      bytes: Buffer.byteLength(body),
      local: false,
      jsExecuted: false,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      requestUrl: target,
      finalUrl: target,
      status: 0,
      ok: false,
      redirected: false,
      contentType: "",
      headers: {},
      body: "",
      bytes: 0,
      local: false,
      jsExecuted: false,
      error: message,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchRobotsTxt(
  pageUrl: string,
  options: { timeoutMs?: number } = {},
): Promise<RobotsAccess> {
  let origin: string;
  try {
    origin = new URL(pageUrl).origin;
  } catch {
    return { fetched: false, url: "", error: "Invalid page URL for robots.txt" };
  }
  const url = `${origin}/robots.txt`;
  const raw = await fetchRaw(url, options);
  if (raw.status === 0) {
    return { fetched: false, url, status: 0, error: "Failed to fetch robots.txt" };
  }
  if (raw.status >= 400) {
    return { fetched: true, url, status: raw.status };
  }
  return {
    fetched: true,
    url,
    status: raw.status,
    file: parseRobotsTxt(raw.body),
  };
}

export function extractSitemapLocs(xml: string): { kind: "urlset" | "sitemapindex" | "unknown"; locs: string[] } {
  const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((match) => {
    const value = match[1];
    return value ? decodeXml(value.trim()) : "";
  }).filter((value) => value.length > 0);

  if (/<sitemapindex[\s>]/i.test(xml)) {
    return { kind: "sitemapindex", locs };
  }
  if (/<urlset[\s>]/i.test(xml)) {
    return { kind: "urlset", locs };
  }
  return { kind: locs.length > 0 ? "urlset" : "unknown", locs };
}

export function looksLikeSitemap(fetchResult: RawFetch): boolean {
  const url = fetchResult.finalUrl.toLowerCase();
  const type = fetchResult.contentType.toLowerCase();
  if (url.includes("sitemap") && (type.includes("xml") || type.includes("text") || fetchResult.body.includes("<urlset") || fetchResult.body.includes("<sitemapindex"))) {
    return true;
  }
  return /<(urlset|sitemapindex)[\s>]/i.test(fetchResult.body);
}

export function loadHtml(body: string): cheerio.CheerioAPI {
  return cheerio.load(body);
}

async function readLocal(target: string): Promise<RawFetch> {
  const absolute = resolve(target);
  const body = await readFile(absolute, "utf8");
  const ext = extname(absolute).toLowerCase();
  const contentType =
    ext === ".xml"
      ? "application/xml"
      : ext === ".md"
        ? "text/markdown"
        : ext === ".json"
          ? "application/json"
          : "text/html";
  const finalUrl = pathToFileURL(absolute).href;
  return {
    requestUrl: target,
    finalUrl,
    status: 200,
    ok: true,
    redirected: false,
    contentType,
    headers: { "content-type": contentType },
    body,
    bytes: Buffer.byteLength(body),
    local: true,
    jsExecuted: false,
  };
}

function pathAllowed(group: RobotsGroup, path: string): boolean {
  let best: { length: number; allow: boolean } | undefined;
  for (const rule of group.rules) {
    if (rule.path.length === 0) {
      continue;
    }
    const pattern = rule.path.startsWith("/") ? rule.path : `/${rule.path}`;
    if (path === pattern || path.startsWith(pattern) || pattern === "/") {
      const length = pattern.length;
      if (
        best === undefined ||
        length > best.length ||
        (length === best.length && rule.allow && !best.allow)
      ) {
        best = { length, allow: rule.allow };
      }
    }
  }
  return best?.allow ?? true;
}

function flattenHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

function decodeXml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}
