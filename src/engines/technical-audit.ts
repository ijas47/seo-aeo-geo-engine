import type { CheerioAPI } from "cheerio";
import {
  AI_CRAWLERS,
  CRAWLER_USER_AGENT,
  extractSitemapLocs,
  fetchRaw,
  fetchRobotsTxt,
  isBotAllowed,
  isHttpUrl,
  loadHtml,
  looksLikeSitemap,
  type RawFetch,
  type RobotsAccess,
} from "../lib/crawler.js";
import { countWords } from "../schemas/entity-graph.js";

export type AuditSeverity = "critical" | "warning" | "pass";

export interface AuditSignal {
  id: string;
  label: string;
  severity: AuditSeverity;
  evidence: string;
  before: string;
  after: string;
}

export interface PageAudit {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  bytes: number;
  jsExecuted: false;
  userAgent: string;
  signals: AuditSignal[];
  summary: { critical: number; warning: number; pass: number };
}

export interface TechnicalAuditReport {
  target: string;
  kind: "page" | "sitemap";
  fetchedAt: string;
  userAgent: string;
  jsExecuted: false;
  pages: PageAudit[];
  summary: { critical: number; warning: number; pass: number; pages: number };
}

export interface TechnicalAuditOptions {
  maxPages?: number;
  timeoutMs?: number;
}

const TITLE_MIN = 30;
const TITLE_MAX = 60;
const META_DESC_MIN = 70;
const META_DESC_MAX = 160;
const THIN_WORD_THRESHOLD = 50;

export async function runTechnicalAudit(
  target: string,
  options: TechnicalAuditOptions = {},
): Promise<TechnicalAuditReport> {
  const maxPages = options.maxPages ?? 20;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const root = await fetchRaw(target, { timeoutMs });

  if (looksLikeSitemap(root) || target.toLowerCase().includes("sitemap")) {
    const pages = await auditSitemap(root, maxPages, timeoutMs);
    return wrapReport(target, "sitemap", pages);
  }

  const page = await auditFetchedPage(root, timeoutMs);
  return wrapReport(target, "page", [page]);
}

async function auditSitemap(
  root: RawFetch,
  maxPages: number,
  timeoutMs: number,
): Promise<PageAudit[]> {
  const parsed = extractSitemapLocs(root.body);
  let locs = parsed.locs;

  if (parsed.kind === "sitemapindex") {
    const nested: string[] = [];
    for (const sitemapUrl of locs.slice(0, maxPages)) {
      const child = await fetchRaw(sitemapUrl, { timeoutMs });
      nested.push(...extractSitemapLocs(child.body).locs);
      if (nested.length >= maxPages) {
        break;
      }
    }
    locs = nested;
  }

  const unique = [...new Set(locs)].slice(0, maxPages);
  if (unique.length === 0) {
    return [
      {
        url: root.requestUrl,
        finalUrl: root.finalUrl,
        status: root.status,
        contentType: root.contentType,
        bytes: root.bytes,
        jsExecuted: false,
        userAgent: CRAWLER_USER_AGENT,
        signals: [
          signal(
            "sitemap_locs",
            "Sitemap URL list",
            "critical",
            "No <loc> entries found in sitemap XML.",
            "Empty or unparseable sitemap",
            "Publish a urlset sitemap with one <loc> per canonical HTML URL, then resubmit in Search Console.",
          ),
        ],
        summary: { critical: 1, warning: 0, pass: 0 },
      },
    ];
  }

  const pages: PageAudit[] = [];
  for (const loc of unique) {
    const fetched = await fetchRaw(loc, { timeoutMs });
    pages.push(await auditFetchedPage(fetched, timeoutMs));
  }
  return pages;
}

async function auditFetchedPage(fetched: RawFetch, timeoutMs: number): Promise<PageAudit> {
  const $ = loadHtml(fetched.body);
  const robots = fetched.local
    ? ({ fetched: false, url: "", error: "Local file; robots.txt not fetched" } satisfies RobotsAccess)
    : await fetchRobotsTxt(fetched.finalUrl || fetched.requestUrl, { timeoutMs });

  const signals = collectSignals(fetched, $, robots);
  return {
    url: fetched.requestUrl,
    finalUrl: fetched.finalUrl,
    status: fetched.status,
    contentType: fetched.contentType,
    bytes: fetched.bytes,
    jsExecuted: false,
    userAgent: CRAWLER_USER_AGENT,
    signals,
    summary: tally(signals),
  };
}

function collectSignals(fetched: RawFetch, $: CheerioAPI, robots: RobotsAccess): AuditSignal[] {
  return [
    httpStatusSignal(fetched),
    httpsSignal(fetched),
    contentTypeSignal(fetched),
    jsShellSignal(fetched, $),
    ...robotsSignals(fetched, robots),
    ...indexabilitySignals(fetched, $),
    ...canonicalSignals(fetched, $),
    ...titleSignals($),
    ...headingSignals($),
    metaDescriptionSignal($),
    metaDescriptionLengthSignal($),
    imageAltSignal($),
    ...linkSignals(fetched, $),
    ...openGraphSignals($),
    ...jsonLdSignals($),
    htmlLangSignal($),
    viewportSignal($),
    charsetSignal($, fetched),
    thinContentSignal($),
  ];
}

function httpStatusSignal(fetched: RawFetch): AuditSignal {
  if (fetched.status === 0) {
    return signal(
      "http_status",
      "HTTP status",
      "critical",
      fetched.error ?? "Request failed before a status code was returned.",
      "Unreachable URL",
      "Serve the URL over HTTPS with a 200 response for crawlers. Check DNS, TLS, and firewall rules.",
    );
  }
  if (fetched.status >= 400) {
    return signal(
      "http_status",
      "HTTP status",
      "critical",
      `HTTP ${fetched.status}`,
      `HTTP ${fetched.status}`,
      "HTTP 200 for indexable HTML. Fix the 4xx/5xx or 301 the URL to its live canonical.",
    );
  }
  if (fetched.status >= 300) {
    return signal(
      "http_status",
      "HTTP status",
      "warning",
      `HTTP ${fetched.status}; final URL ${fetched.finalUrl}`,
      `HTTP ${fetched.status}`,
      "HTTP 200 at the canonical URL. Avoid hop chains; point links and sitemaps at the final URL.",
    );
  }
  return signal(
    "http_status",
    "HTTP status",
    "pass",
    `HTTP ${fetched.status}`,
    `HTTP ${fetched.status}`,
    "No change required.",
  );
}

function httpsSignal(fetched: RawFetch): AuditSignal {
  if (fetched.local) {
    return signal(
      "https",
      "HTTPS",
      "pass",
      "Local file source.",
      "file://",
      "No change required for local fixtures.",
    );
  }
  const https = fetched.finalUrl.startsWith("https://");
  return signal(
    "https",
    "HTTPS",
    https ? "pass" : "critical",
    https ? "Fetched over HTTPS." : `Fetched over ${fetched.finalUrl.slice(0, 5)}`,
    https ? "https://" : "http://",
    https ? "No change required." : "Redirect HTTP to HTTPS and serve the certificate on the canonical host.",
  );
}

function contentTypeSignal(fetched: RawFetch): AuditSignal {
  const type = fetched.contentType.toLowerCase();
  const html = type.includes("html") || type.includes("xml") || type.includes("markdown") || type.length === 0;
  return signal(
    "content_type",
    "Content-Type",
    html ? "pass" : "warning",
    fetched.contentType || "(missing Content-Type)",
    fetched.contentType || "unset",
    html
      ? "No change required."
      : "Content-Type: text/html; charset=utf-8 for indexable pages.",
  );
}

function jsShellSignal(fetched: RawFetch, $: CheerioAPI): AuditSignal {
  const textWords = countWords(visibleText($));
  const scripts = $("script:not([type='application/ld+json'])").length;
  const thinShell = textWords < THIN_WORD_THRESHOLD && scripts >= 3;
  return signal(
    "raw_html_body",
    "Raw HTML before JS execution",
    thinShell ? "warning" : "pass",
    `${textWords} visible words and ${scripts} script tags in the raw response (jsExecuted=false).`,
    thinShell
      ? "Most body copy is injected by JavaScript"
      : "Crawler-visible HTML contains the page copy",
    thinShell
      ? "Server-render the main heading, 40–80 word answer passage, and links in the first HTML response. Search and AI crawlers in this engine do not execute JS."
      : "No change required.",
  );
}

function robotsSignals(fetched: RawFetch, robots: RobotsAccess): AuditSignal[] {
  const reachable = robotsReachableSignal(robots);
  if (fetched.local || !robots.file) {
    return [
      reachable,
      ...AI_CRAWLERS.map((bot) =>
        signal(
          `robots_${bot.id}`,
          `${bot.name} robots.txt access`,
          robots.file ? "pass" : "warning",
          robots.file
            ? `${bot.name} allowed (default).`
            : robots.error ?? "robots.txt was not parsed, so AI crawler rules are unverified.",
          robots.file ? `User-agent: ${bot.name}\nAllow: /` : "Missing or unparsed robots.txt",
          robots.file
            ? "No change required."
            : `Fetchable /robots.txt with:\nUser-agent: ${bot.name}\nAllow: /`,
        ),
      ),
    ];
  }

  let path = "/";
  try {
    path = new URL(fetched.finalUrl).pathname || "/";
  } catch {
    path = "/";
  }

  const botSignals = AI_CRAWLERS.map((bot) => {
    const allowed = isBotAllowed(robots.file as NonNullable<RobotsAccess["file"]>, bot.name, path);
    return signal(
      `robots_${bot.id}`,
      `${bot.name} robots.txt access`,
      allowed ? "pass" : "critical",
      allowed
        ? `${bot.name} may fetch ${path}.`
        : `${bot.name} is disallowed for ${path}. AI citation engines that honor robots.txt will skip this URL.`,
      allowed ? `User-agent: ${bot.name}\nAllow: /` : `User-agent: ${bot.name}\nDisallow: /`,
      allowed
        ? "No change required."
        : `User-agent: ${bot.name}\nAllow: /\n\nRemove the Disallow rule that blocks ${path} unless the URL must stay unpublished.`,
    );
  });

  return [reachable, ...botSignals];
}

function robotsReachableSignal(robots: RobotsAccess): AuditSignal {
  if (!robots.fetched) {
    return signal(
      "robots_txt",
      "robots.txt reachable",
      "warning",
      robots.error ?? "robots.txt was not fetched.",
      "Unreachable robots.txt",
      "Serve https://{host}/robots.txt as text/plain with a 200. A missing file is treated as allow-all, but AI crawler rules cannot be verified.",
    );
  }
  if ((robots.status ?? 500) >= 500) {
    return signal(
      "robots_txt",
      "robots.txt reachable",
      "warning",
      `robots.txt returned HTTP ${robots.status}.`,
      `HTTP ${robots.status}`,
      "HTTP 200 for /robots.txt. 5xx responses make crawler access ambiguous.",
    );
  }
  if ((robots.status ?? 200) >= 400) {
    return signal(
      "robots_txt",
      "robots.txt reachable",
      "pass",
      `robots.txt returned HTTP ${robots.status}; crawlers treat this as allow-all.`,
      `HTTP ${robots.status}`,
      "Optional: add an explicit Allow for GPTBot, ClaudeBot, PerplexityBot, Google-Extended, and OAI-SearchBot.",
    );
  }
  return signal(
    "robots_txt",
    "robots.txt reachable",
    "pass",
    `Fetched ${robots.url} (HTTP ${robots.status}).`,
    "200 text/plain",
    "No change required.",
  );
}

function indexabilitySignals(fetched: RawFetch, $: CheerioAPI): AuditSignal[] {
  const header = fetched.headers["x-robots-tag"] ?? "";
  const meta = $("meta[name='robots'], meta[name='googlebot']").first().attr("content") ?? "";
  const combined = `${header} ${meta}`.toLowerCase();
  const noindex = /\bnoindex\b/.test(combined);
  return [
    signal(
      "noindex",
      "Indexability (noindex)",
      noindex ? "critical" : "pass",
      noindex
        ? `noindex found in X-Robots-Tag="${header}" meta robots="${meta}".`
        : "No noindex directive in X-Robots-Tag or meta robots.",
      noindex ? `noindex (${header || meta})` : "index,follow",
      noindex
        ? "Remove noindex from X-Robots-Tag and <meta name=\"robots\"> on URLs that should rank or be cited."
        : "No change required.",
    ),
  ];
}

function canonicalSignals(fetched: RawFetch, $: CheerioAPI): AuditSignal[] {
  const hrefs = $("link[rel='canonical']")
    .map((_, el) => $(el).attr("href")?.trim() ?? "")
    .get()
    .filter((href) => href.length > 0);

  const present = signal(
    "canonical_present",
    "Canonical tag present",
    hrefs.length > 0 ? "pass" : "warning",
    hrefs.length > 0 ? `Found ${hrefs.length} canonical tag(s).` : "No <link rel=\"canonical\"> in the raw HTML.",
    hrefs[0] ?? "(missing)",
    hrefs.length > 0
      ? "No change required."
      : `<link rel="canonical" href="${fetched.finalUrl.split("#")[0]}" />`,
  );

  const conflict = signal(
    "canonical_conflict",
    "Canonical tag conflicts",
    hrefs.length > 1 ? "critical" : "pass",
    hrefs.length > 1 ? `Multiple canonicals: ${hrefs.join(" | ")}` : "A single canonical tag is present or none exists.",
    hrefs.join(" | ") || "(none)",
    hrefs.length > 1
      ? `Keep one self-referencing canonical: <link rel="canonical" href="${resolveUrl(fetched.finalUrl, hrefs[0] ?? fetched.finalUrl)}" />`
      : "No change required.",
  );

  const canonicalUrl = hrefs[0] ? resolveUrl(fetched.finalUrl, hrefs[0]) : "";
  const self = canonicalUrl.length > 0 && canonicalEquals(canonicalUrl, fetched.finalUrl);
  const selfRef = signal(
    "canonical_self_ref",
    "Canonical is self-referencing",
    hrefs.length === 0 ? "warning" : self ? "pass" : "critical",
    hrefs.length === 0
      ? "Cannot verify self-reference without a canonical tag."
      : `Canonical ${canonicalUrl} vs fetched ${fetched.finalUrl}.`,
    canonicalUrl || "(missing)",
    hrefs.length === 0 || self
      ? self
        ? "No change required."
        : `<link rel="canonical" href="${stripHash(fetched.finalUrl)}" />`
      : `Before: href="${hrefs[0]}". After: href="${stripHash(fetched.finalUrl)}" (self-referencing, matching the live URL).`,
  );

  return [present, conflict, selfRef];
}

function titleSignals($: CheerioAPI): AuditSignal[] {
  const title = $("title").first().text().replace(/\s+/g, " ").trim();
  const present = signal(
    "title_present",
    "Title tag present",
    title.length > 0 ? "pass" : "critical",
    title.length > 0 ? `title="${title}"` : "No <title> tag in raw HTML.",
    title || "(missing)",
    title.length > 0
      ? "No change required."
      : "<title>Primary topic | Brand</title> between 30 and 60 characters.",
  );

  let lengthSeverity: AuditSeverity = "pass";
  if (title.length === 0) {
    lengthSeverity = "critical";
  } else if (title.length < TITLE_MIN || title.length > TITLE_MAX) {
    lengthSeverity = "warning";
  }
  const length = signal(
    "title_length",
    "Title tag length",
    lengthSeverity,
    title.length === 0 ? "Empty title." : `${title.length} characters (target ${TITLE_MIN}–${TITLE_MAX}).`,
    title || "(missing)",
    title.length === 0
      ? "<title>Primary topic | Brand</title>"
      : title.length < TITLE_MIN
        ? `Lengthen the title with the primary query and brand. Before: "${title}". After: a 30–60 character unique title that matches the H1.`
        : title.length > TITLE_MAX
          ? `Shorten to 30–60 characters so SERPs and answer engines do not truncate. Before: "${title}".`
          : "No change required.",
  );

  return [present, length];
}

function headingSignals($: CheerioAPI): AuditSignal[] {
  const h1s = $("h1")
    .map((_, el) => $(el).text().replace(/\s+/g, " ").trim())
    .get()
    .filter((text) => text.length > 0);
  const title = $("title").first().text().replace(/\s+/g, " ").trim();

  const h1Count = signal(
    "h1_single",
    "Single H1",
    h1s.length === 1 ? "pass" : h1s.length === 0 ? "critical" : "warning",
    h1s.length === 0 ? "No H1 in raw HTML." : `${h1s.length} H1 tag(s): ${h1s.join(" | ")}`,
    h1s.join(" | ") || "(missing)",
    h1s.length === 1
      ? "No change required."
      : h1s.length === 0
        ? `<h1>${title || "Primary topic"}</h1> as the only H1, matching the title.`
        : `Keep one H1. Before: ${h1s.length} H1s. After: a single H1 "${h1s[0]}"; demote the rest to H2.`,
  );

  const overlap = titleH1Overlap(title, h1s[0] ?? "");
  let alignSeverity: AuditSeverity = "pass";
  if (title.length === 0 || h1s.length === 0) {
    alignSeverity = "warning";
  } else if (overlap < 0.25) {
    alignSeverity = "critical";
  } else if (overlap < 0.45) {
    alignSeverity = "warning";
  }
  const alignment = signal(
    "title_h1_alignment",
    "Title and H1 alignment",
    alignSeverity,
    title.length === 0 || h1s.length === 0
      ? "Need both a title and an H1 to compare."
      : `Token overlap ${Math.round(overlap * 100)}% between title and H1.`,
    `title="${title}" h1="${h1s[0] ?? ""}"`,
    alignSeverity === "pass"
      ? "No change required."
      : `Rewrite the title and H1 so they share the primary query. Before: title="${title}" / h1="${h1s[0] ?? ""}". After: the same core phrase in both, with the title slightly more compact.`,
  );

  const outline = $("h1, h2, h3, h4, h5, h6")
    .toArray()
    .map((el) => String($(el).prop("tagName") ?? "").toLowerCase())
    .filter((tag) => /^h[1-6]$/.test(tag));
  const skips = headingSkips(outline);
  const hierarchy = signal(
    "heading_hierarchy",
    "Heading hierarchy",
    skips.length === 0 ? "pass" : "warning",
    skips.length === 0
      ? `Logical outline: ${outline.join(" → ") || "(no headings)"}.`
      : `Skipped levels: ${skips.join("; ")}. Outline: ${outline.join(" → ")}.`,
    outline.join(" → ") || "(none)",
    skips.length === 0
      ? "No change required."
      : "Use one H1, then H2 sections, then H3 under the parent H2. Do not jump from H1 to H3/H4.",
  );

  return [h1Count, alignment, hierarchy];
}

function metaDescriptionSignal($: CheerioAPI): AuditSignal {
  const desc = metaContent($, "description");
  return signal(
    "meta_description",
    "Meta description present",
    desc.length > 0 ? "pass" : "warning",
    desc.length > 0 ? desc : "No meta description in raw HTML.",
    desc || "(missing)",
    desc.length > 0
      ? "No change required."
      : '<meta name="description" content="One sentence that answers the query and names the brand. 70–160 characters.">',
  );
}

function metaDescriptionLengthSignal($: CheerioAPI): AuditSignal {
  const desc = metaContent($, "description");
  let severity: AuditSeverity = "pass";
  if (desc.length === 0) {
    severity = "warning";
  } else if (desc.length < META_DESC_MIN || desc.length > META_DESC_MAX) {
    severity = "warning";
  }
  return signal(
    "meta_description_length",
    "Meta description length",
    severity,
    desc.length === 0 ? "Empty." : `${desc.length} characters (target ${META_DESC_MIN}–${META_DESC_MAX}).`,
    desc || "(missing)",
    desc.length === 0
      ? "Add a 70–160 character description that restates the H1 promise."
      : desc.length < META_DESC_MIN
        ? `Before: "${desc}". After: expand to 70–160 characters with the primary benefit and a concrete noun.`
        : desc.length > META_DESC_MAX
          ? `Before: "${desc}". After: cut to 160 characters, keeping the first clause intact.`
          : "No change required.",
  );
}

function imageAltSignal($: CheerioAPI): AuditSignal {
  const images = $("img").toArray();
  const missing = images.filter((el) => {
    const alt = $(el).attr("alt");
    return alt === undefined;
  });
  const empty = images.filter((el) => $(el).attr("alt") === "");
  const severity: AuditSeverity =
    images.length === 0 ? "pass" : missing.length > 0 ? "warning" : empty.length === images.length && images.length > 0 ? "warning" : "pass";
  return signal(
    "image_alt",
    "Image alt text",
    severity,
    `${images.length} img tags; ${missing.length} missing alt; ${empty.length} empty alt.`,
    missing.length > 0 ? "alt attribute absent" : "alt present",
    severity === "pass"
      ? "No change required."
      : 'Before: <img src="hero.jpg">. After: <img src="hero.jpg" alt="Concrete description of the image">. Empty alt="" only for decorative images.',
  );
}

function linkSignals(fetched: RawFetch, $: CheerioAPI): AuditSignal[] {
  let host = "";
  try {
    host = new URL(fetched.finalUrl).host;
  } catch {
    host = "";
  }
  let internal = 0;
  let external = 0;
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href")?.trim() ?? "";
    if (href.length === 0 || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:") || href.startsWith("javascript:")) {
      return;
    }
    try {
      const url = new URL(href, fetched.finalUrl);
      if (host && url.host === host) {
        internal += 1;
      } else if (url.protocol === "http:" || url.protocol === "https:") {
        external += 1;
      }
    } catch {
      internal += 1;
    }
  });

  const internalSignal = signal(
    "internal_links",
    "Internal link count",
    internal > 0 ? "pass" : "warning",
    `${internal} internal hyperlinks.`,
    `${internal} internal`,
    internal > 0
      ? "No change required."
      : "Add contextual internal links to the parent hub and one related article. Before: 0 internal links. After: at least 2 descriptive-anchor links on-domain.",
  );
  const externalSignal = signal(
    "external_links",
    "External link count",
    "pass",
    `${external} external hyperlinks.`,
    `${external} external`,
    "Keep citations to live sources. Do not strip all outbound links; verify they 200 before using them in outreach later.",
  );
  return [internalSignal, externalSignal];
}

function openGraphSignals($: CheerioAPI): AuditSignal[] {
  const title = og($, "og:title");
  const desc = og($, "og:description");
  const image = og($, "og:image");
  const url = og($, "og:url");
  return [
    ogSignal("og_title", "Open Graph title", title, 'property="og:title" content="Match the page title"'),
    ogSignal("og_description", "Open Graph description", desc, 'property="og:description" content="Match the meta description"'),
    ogSignal("og_image", "Open Graph image", image, 'property="og:image" content="https://example.com/og.png"'),
    ogSignal("og_url", "Open Graph url", url, 'property="og:url" content="https://example.com/canonical-path"'),
  ];
}

function jsonLdSignals($: CheerioAPI): AuditSignal[] {
  const scripts = $("script[type='application/ld+json']");
  const present = signal(
    "json_ld_present",
    "JSON-LD present",
    scripts.length > 0 ? "pass" : "warning",
    scripts.length > 0 ? `${scripts.length} JSON-LD block(s).` : "No application/ld+json script in raw HTML.",
    scripts.length > 0 ? "application/ld+json" : "(missing)",
    scripts.length > 0
      ? "No change required."
      : "Add Organization + Person (sameAs) JSON-LD from `geo-engine entity graph`. AI profiles read the raw HTML block.",
  );

  if (scripts.length === 0) {
    return [
      present,
      signal(
        "json_ld_valid",
        "JSON-LD schema validity",
        "warning",
        "Nothing to validate.",
        "(missing)",
        "Emit valid JSON-LD with @context https://schema.org and an @type of Organization, Person, Article, or FAQPage.",
      ),
    ];
  }

  const errors: string[] = [];
  const types: string[] = [];
  scripts.each((_, el) => {
    const raw = $(el).contents().text();
    try {
      const parsed: unknown = JSON.parse(raw);
      inspectJsonLd(parsed, types, errors);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`Invalid JSON: ${message}`);
    }
  });

  const valid = errors.length === 0 && types.length > 0;
  return [
    present,
    signal(
      "json_ld_valid",
      "JSON-LD schema validity",
      valid ? "pass" : "critical",
      valid
        ? `Parsed types: ${[...new Set(types)].join(", ")}.`
        : errors.join(" ") || "JSON-LD parsed but @type was missing.",
      valid ? [...new Set(types)].join(", ") : errors[0] ?? "invalid",
      valid
        ? "No change required."
        : "Before: broken or typeless JSON-LD. After: a single <script type=\"application/ld+json\"> containing parseable schema.org nodes with @type (use `geo-engine entity graph`).",
    ),
  ];
}

function htmlLangSignal($: CheerioAPI): AuditSignal {
  const lang = $("html").attr("lang")?.trim() ?? "";
  return signal(
    "html_lang",
    "html lang attribute",
    lang.length > 0 ? "pass" : "warning",
    lang.length > 0 ? `lang="${lang}"` : "No lang on <html>.",
    lang || "(missing)",
    lang.length > 0 ? "No change required." : '<html lang="en"> (or the real language of the page).',
  );
}

function viewportSignal($: CheerioAPI): AuditSignal {
  const content = $("meta[name='viewport']").attr("content") ?? "";
  return signal(
    "viewport",
    "Viewport meta",
    content.length > 0 ? "pass" : "warning",
    content.length > 0 ? content : "No viewport meta tag.",
    content || "(missing)",
    content.length > 0
      ? "No change required."
      : '<meta name="viewport" content="width=device-width, initial-scale=1">',
  );
}

function charsetSignal($: CheerioAPI, fetched: RawFetch): AuditSignal {
  const meta =
    $("meta[charset]").attr("charset") ??
    $("meta[http-equiv='content-type' i]").attr("content") ??
    "";
  const header = fetched.headers["content-type"] ?? "";
  const ok = /utf-8/i.test(`${meta} ${header}`) || meta.length > 0;
  return signal(
    "charset",
    "Charset",
    ok ? "pass" : "warning",
    meta || header || "No charset declared.",
    meta || header || "(missing)",
    ok ? "No change required." : '<meta charset="utf-8"> in the first 1024 bytes of raw HTML.',
  );
}

function thinContentSignal($: CheerioAPI): AuditSignal {
  const words = countWords(visibleText($));
  const severity: AuditSeverity = words < THIN_WORD_THRESHOLD ? "warning" : "pass";
  return signal(
    "thin_content",
    "Visible word count in raw HTML",
    severity,
    `${words} words in crawler-visible text.`,
    `${words} words`,
    severity === "pass"
      ? "No change required."
      : "Before: a JS shell or stub paragraph. After: at least one H1 and a 40–80 word answer passage in the raw HTML, then supporting H2s. Do not spin extra URLs to inflate word count.",
  );
}

function inspectJsonLd(node: unknown, types: string[], errors: string[]): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      inspectJsonLd(item, types, errors);
    }
    return;
  }
  if (node === null || typeof node !== "object") {
    errors.push("JSON-LD root is not an object.");
    return;
  }
  const record = node as Record<string, unknown>;
  if (record["@graph"] !== undefined) {
    inspectJsonLd(record["@graph"], types, errors);
  }
  const rawType = record["@type"];
  if (typeof rawType === "string") {
    types.push(rawType);
  } else if (Array.isArray(rawType)) {
    for (const item of rawType) {
      if (typeof item === "string") {
        types.push(item);
      }
    }
  } else if (record["@graph"] === undefined) {
    errors.push("JSON-LD node is missing @type.");
  }
  const context = record["@context"];
  if (typeof context === "string" && !context.includes("schema.org") && record["@graph"] === undefined) {
    errors.push(`@context is not schema.org (${context}).`);
  }
}

function ogSignal(id: string, label: string, value: string, after: string): AuditSignal {
  return signal(
    id,
    label,
    value.length > 0 ? "pass" : "warning",
    value.length > 0 ? value : `Missing ${label}.`,
    value || "(missing)",
    value.length > 0 ? "No change required." : `<meta ${after} />`,
  );
}

function og($: CheerioAPI, property: string): string {
  return (
    $(`meta[property='${property}']`).attr("content")?.trim() ??
    $(`meta[name='${property}']`).attr("content")?.trim() ??
    ""
  );
}

function metaContent($: CheerioAPI, name: string): string {
  return $(`meta[name='${name}']`).attr("content")?.replace(/\s+/g, " ").trim() ?? "";
}

function visibleText($: CheerioAPI): string {
  const copy = loadHtml($.root().html() ?? "");
  copy("script, style, noscript").remove();
  return copy("body").text() || copy.root().text();
}

function titleH1Overlap(title: string, h1: string): number {
  const a = new Set(tokens(title));
  const b = new Set(tokens(h1));
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  let inter = 0;
  for (const token of a) {
    if (b.has(token)) {
      inter += 1;
    }
  }
  return inter / Math.min(a.size, b.size);
}

function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 4);
}

function headingSkips(outline: string[]): string[] {
  const skips: string[] = [];
  let prev = 0;
  for (const tag of outline) {
    const level = Number(tag.replace("h", ""));
    if (prev > 0 && level > prev + 1) {
      skips.push(`h${prev} → h${level}`);
    }
    prev = level;
  }
  return skips;
}

function canonicalEquals(a: string, b: string): boolean {
  return normalizeUrl(a) === normalizeUrl(b);
}

function normalizeUrl(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    const path = url.pathname.replace(/\/+$/, "") || "/";
    return `${url.protocol}//${url.host.toLowerCase()}${path}${url.search}`;
  } catch {
    return stripHash(value).replace(/\/+$/, "");
  }
}

function resolveUrl(base: string, href: string): string {
  try {
    return new URL(href, base).href;
  } catch {
    return href;
  }
}

function stripHash(value: string): string {
  const index = value.indexOf("#");
  return index === -1 ? value : value.slice(0, index);
}

function wrapReport(
  target: string,
  kind: "page" | "sitemap",
  pages: PageAudit[],
): TechnicalAuditReport {
  const summary = { critical: 0, warning: 0, pass: 0, pages: pages.length };
  for (const page of pages) {
    summary.critical += page.summary.critical;
    summary.warning += page.summary.warning;
    summary.pass += page.summary.pass;
  }
  return {
    target,
    kind,
    fetchedAt: new Date().toISOString(),
    userAgent: CRAWLER_USER_AGENT,
    jsExecuted: false,
    pages,
    summary,
  };
}

function tally(signals: AuditSignal[]): PageAudit["summary"] {
  const summary = { critical: 0, warning: 0, pass: 0 };
  for (const item of signals) {
    summary[item.severity] += 1;
  }
  return summary;
}

function signal(
  id: string,
  label: string,
  severity: AuditSeverity,
  evidence: string,
  before: string,
  after: string,
): AuditSignal {
  return { id, label, severity, evidence, before, after };
}

export function isHttpTarget(value: string): boolean {
  return isHttpUrl(value);
}
