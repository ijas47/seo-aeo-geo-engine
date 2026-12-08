import { canonicalOrigin, type Brand } from "../schemas/entity-graph.js";

export function brandNames(brand: Brand): string[] {
  const names = new Set<string>([brand.name.trim()]);
  const host = hostnameOf(brand.canonicalUrl);
  if (host) {
    names.add(host);
    names.add(host.replace(/^www\./, ""));
  }
  const origin = canonicalOrigin(brand.canonicalUrl);
  try {
    const url = new URL(origin);
    const slug = url.pathname.split("/").filter(Boolean).join(" ");
    if (slug.length >= 4) {
      names.add(slug.replace(/[-_]/g, " "));
    }
  } catch {
    // ignore invalid canonical URLs; name + host still match
  }
  return [...names].filter((name) => name.length >= 3);
}

export function hostnameOf(value: string): string | undefined {
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    return url.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

export function isOwnedUrl(value: string, brand: Brand): boolean {
  let candidate: URL;
  let canonical: URL;
  try {
    candidate = new URL(value);
    canonical = new URL(brand.canonicalUrl);
  } catch {
    return false;
  }
  const candidateHost = candidate.hostname.toLowerCase().replace(/^www\./, "");
  const canonicalHost = canonical.hostname.toLowerCase().replace(/^www\./, "");
  if (candidateHost !== canonicalHost) {
    return false;
  }
  const prefix = canonical.pathname.replace(/\/$/, "");
  if (prefix.length <= 1) {
    return true;
  }
  return candidate.pathname.replace(/\/$/, "").startsWith(prefix) || candidate.href.startsWith(canonicalOrigin(brand.canonicalUrl));
}

export function pageMentionsBrand(text: string, brand: Brand): boolean {
  const haystack = normalize(text);
  return brandNames(brand).some((name) => haystack.includes(normalize(name)));
}

export function competitorLabels(domain: string): string[] {
  const host = domain.toLowerCase().replace(/^www\./, "").trim();
  const name = host.replace(/\.(com|io|ai|co|net|org|app|dev|so)$/i, "");
  const labels = new Set<string>([host, name]);
  const spaced = name
    .replace(/([a-z])seo$/i, "$1 seo")
    .replace(/([a-z])ai$/i, "$1 ai")
    .trim();
  if (spaced !== name) {
    labels.add(spaced);
  }
  return [...labels].filter((label) => label.length >= 4);
}

export function findCompetitors(text: string, competitors: readonly string[]): string[] {
  const haystack = normalize(text);
  const hits: string[] = [];
  for (const domain of competitors) {
    const labels = competitorLabels(domain);
    const matched = labels.some((label) => {
      if (label.includes(".")) {
        return haystack.includes(label) || haystack.includes(label.replace(/\./g, " "));
      }
      return new RegExp(`\\b${escapeRegExp(label)}\\b`, "i").test(text);
    });
    if (matched) {
      hits.push(domain);
    }
  }
  return hits;
}

export function extractUrls(text: string): string[] {
  const found = new Set<string>();
  const markdown = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi;
  for (const match of text.matchAll(markdown)) {
    const url = match[2];
    if (url) {
      found.add(stripTrailingPunctuation(url));
    }
  }
  const raw = /https?:\/\/[^\s<>)"']+/gi;
  for (const match of text.matchAll(raw)) {
    const url = match[0];
    if (url) {
      found.add(stripTrailingPunctuation(url));
    }
  }
  return [...found];
}

export function classifyCitedUrl(url: string): CitedUrlKind {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "other";
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const path = `${parsed.pathname}${parsed.search}`.toLowerCase();
  if (host === "reddit.com" || host.endsWith(".reddit.com")) {
    return "reddit";
  }
  if (
    host === "g2.com" ||
    host === "capterra.com" ||
    host === "trustradius.com" ||
    host === "gartner.com" ||
    host === "trustpilot.com"
  ) {
    return "review";
  }
  if (
    host === "producthunt.com" ||
    host === "alternativeto.net" ||
    host === "saashub.com" ||
    host === "futurepedia.io" ||
    host === "theresanaiforthat.com" ||
    host === "toolify.ai" ||
    host === "aitoolslist.com"
  ) {
    return "directory";
  }
  if (
    /\/(best-|top-\d+|roundup|alternatives?|vs-|versus)/i.test(path) ||
    /best-|top-\d+-|roundup|alternatives/.test(host)
  ) {
    return "listicle";
  }
  return "other";
}

export type CitedUrlKind = "listicle" | "directory" | "reddit" | "review" | "owned" | "competitor" | "other";

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9.]+/g, " ").replace(/\s+/g, " ").trim();
}

function stripTrailingPunctuation(url: string): string {
  return url.replace(/[.,;:!?)]+$/g, "");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
