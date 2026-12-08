import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { z } from "zod";
import { fetchRaw, isHttpUrl, loadHtml } from "../lib/crawler.js";
import {
  countWords,
  type Brand,
  type Guardrails,
  type SiteConfig,
} from "../schemas/entity-graph.js";

export type FanoutCoverage = "ANSWERED" | "PARTLY" | "MISSING";
export type FanoutMode = "llm" | "dry-run" | "heuristic";

export interface FanoutPatch {
  heading: string;
  passage: string;
  markdown: string;
  wordCount: number;
  instruction: string;
}

export interface FanoutSubquery {
  query: string;
  coverage: FanoutCoverage;
  heading?: string;
  passage?: string;
  wordCount?: number;
  reason: string;
  patch?: FanoutPatch;
}

export interface FanoutReport {
  prompt: string;
  source: { type: "url" | "file"; path: string };
  mode: FanoutMode;
  model?: string;
  jsExecuted: false;
  subqueries: FanoutSubquery[];
  patches: FanoutPatch[];
  summary: { ANSWERED: number; PARTLY: number; MISSING: number };
  antiScaledContent: string;
  warnings: string[];
}

export interface FanoutOptions {
  prompt: string;
  source: string;
  dryRun?: boolean;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  config?: SiteConfig;
  timeoutMs?: number;
}

const SubqueryListSchema = z.object({
  subqueries: z.array(z.string().min(6)).min(6).max(10),
});

const PatchBatchSchema = z.object({
  patches: z.array(
    z.object({
      query: z.string().min(1),
      heading: z.string().min(1),
      passage: z.string().min(1),
    }),
  ),
});

const DEFAULT_GUARDRAILS: Guardrails = {
  autoPublish: false,
  maxNewPagesPerDay: 1,
  maxPageFixesPerDay: 1,
  minPassageWords: 40,
  maxPassageWords: 80,
};

const HEDGING =
  /^(in this (article|post|guide|page)|this (article|post|guide) (will|covers)|welcome to|as (we|you) (will )?(see|explore)|click here)/i;

const STOPWORDS = new Set([
  "about", "after", "into", "from", "with", "that", "this", "these", "those",
  "what", "which", "when", "where", "your", "their", "have", "does", "should",
  "would", "could", "best", "how", "the", "and", "for", "are", "but", "not",
]);

const PATCH_INSTRUCTION =
  "Insert this H2 and the 40–80 word passage into the EXISTING page, immediately under the heading. Do not create a new URL, tag page, or thin supporting article for this sub-query.";

export async function runFanoutAnalyzer(options: FanoutOptions): Promise<FanoutReport> {
  await loadDotEnv();
  const llm = resolveLlm(options);
  const guardrails = options.config?.guardrails ?? DEFAULT_GUARDRAILS;
  const warnings: string[] = [];

  const loaded = await loadSource(options.source, options.timeoutMs ?? 15_000);
  const sections = loaded.sections;
  const pageText = sections.map((section) => `${section.heading}\n${section.body}`).join("\n");

  let queries: string[];
  let mode: FanoutMode = llm.dryRun ? "dry-run" : "heuristic";

  if (!llm.dryRun && llm.apiKey) {
    try {
      queries = await decomposeWithLlm(options.prompt, llm);
      mode = "llm";
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`LLM decompose failed (${message}); using heuristic fan-out.`);
      queries = heuristicFanout(options.prompt);
      mode = "heuristic";
    }
  } else {
    queries = heuristicFanout(options.prompt);
  }

  queries = clampQueryCount(queries, options.prompt);

  const scored = queries.map((query) => scoreSubquery(query, sections, pageText, guardrails));

  const needsPatch = scored.filter(
    (item) => item.coverage === "MISSING" || item.coverage === "PARTLY",
  );

  let patches: FanoutPatch[] = [];
  if (needsPatch.length > 0 && mode === "llm" && llm.apiKey) {
    try {
      patches = await patchesWithLlm(
        options.prompt,
        needsPatch.map((item) => item.query),
        options.config?.brand,
        guardrails,
        llm,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`LLM patch writer failed (${message}); using heuristic passages.`);
      patches = needsPatch.map((item) =>
        heuristicPatch(item.query, options.config?.brand, guardrails),
      );
    }
  } else {
    patches = needsPatch.map((item) =>
      heuristicPatch(item.query, options.config?.brand, guardrails),
    );
  }

  const patchByQuery = new Map(needsPatch.map((item, index) => [item.query, patches[index]]));
  const subqueries: FanoutSubquery[] = scored.map((item) => {
    const patch = patchByQuery.get(item.query);
    if (patch === undefined) {
      return item;
    }
    return { ...item, patch };
  });

  const summary = { ANSWERED: 0, PARTLY: 0, MISSING: 0 };
  for (const item of subqueries) {
    summary[item.coverage] += 1;
  }

  const report: FanoutReport = {
    prompt: options.prompt,
    source: loaded.source,
    mode,
    jsExecuted: false,
    subqueries,
    patches: subqueries.flatMap((item) => (item.patch ? [item.patch] : [])),
    summary,
    antiScaledContent:
      "Never spin up thin separate pages for these sub-queries. Patch the existing URL with one answer-first H2 block per gap, then stop. The daily cap remains 1 new page + 1 decay/fan-out fix.",
    warnings,
  };

  if (llm.model !== undefined && mode === "llm") {
    report.model = llm.model;
  }

  return report;
}

export function heuristicFanout(prompt: string): string[] {
  const topic = extractTopic(prompt);
  const original = normalizeQuestion(prompt);
  const seeds = [
    original,
    `What is ${topic}?`,
    `How does ${topic} work?`,
    `How do I implement ${topic} step by step?`,
    `${topic} vs alternatives`,
    `What does ${topic} cost?`,
    `Who is ${topic} for?`,
    `How do I measure ${topic} results?`,
    `What are common mistakes with ${topic}?`,
    `How does ${topic} affect SEO and AI citations?`,
    `What on-page format helps ${topic} get quoted by answer engines?`,
  ];
  return clampQueryCount(seeds, prompt);
}

export function scoreSubquery(
  query: string,
  sections: PageSection[],
  pageText: string,
  guardrails: Guardrails,
): FanoutSubquery {
  const match = bestHeadingMatch(query, sections);
  if (match && headingMatches(match.heading, query)) {
    const leading = leadingPassage(match.body, guardrails.maxPassageWords);
    const words = countWords(leading);
    const inWindow = words >= guardrails.minPassageWords && words <= guardrails.maxPassageWords;
    const direct = leading.length > 0 && !HEDGING.test(leading.trim());
    if (inWindow && direct) {
      return {
        query,
        coverage: "ANSWERED",
        heading: match.heading,
        passage: leading,
        wordCount: words,
        reason: `Matching heading "${match.heading}" with a ${words}-word standalone passage immediately underneath.`,
      };
    }
    return {
      query,
      coverage: "PARTLY",
      heading: match.heading,
      passage: leading,
      wordCount: words,
      reason: inWindow
        ? `Heading exists but the passage under it is empty or hedged instead of a direct answer.`
        : `Heading exists but the passage underneath has ${words} words (need ${guardrails.minPassageWords}–${guardrails.maxPassageWords}) or is not a self-contained quote.`,
    };
  }

  if (mentionsQuery(pageText, query)) {
    return {
      query,
      coverage: "PARTLY",
      reason:
        "The page mentions this concept but has no matching explicit heading with a 40–80 word answer-first passage immediately underneath.",
    };
  }

  return {
    query,
    coverage: "MISSING",
    reason: "Sub-query is not addressed on the page.",
  };
}

interface PageSection {
  heading: string;
  level: number;
  body: string;
}

interface LlmConfig {
  dryRun: boolean;
  apiKey?: string;
  baseUrl: string;
  model: string;
}

interface LoadedSource {
  source: { type: "url" | "file"; path: string };
  body: string;
  sections: PageSection[];
}

function resolveLlm(options: FanoutOptions): LlmConfig {
  if (options.dryRun === true) {
    return {
      dryRun: true,
      baseUrl: "",
      model: "heuristic",
      ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
    };
  }

  const apiKey =
    options.apiKey ??
    process.env.OPENAI_API_KEY ??
    process.env.OPENROUTER_API_KEY;
  const usingOpenRouter =
    options.apiKey === undefined &&
    !process.env.OPENAI_API_KEY &&
    Boolean(process.env.OPENROUTER_API_KEY);

  const baseUrl =
    options.baseUrl ??
    process.env.OPENAI_BASE_URL ??
    (usingOpenRouter ? "https://openrouter.ai/api/v1" : "https://api.openai.com/v1");

  const model =
    options.model ??
    process.env.OPENAI_MODEL ??
    process.env.OPENROUTER_MODEL ??
    (usingOpenRouter ? "openai/gpt-4o-mini" : "gpt-4o-mini");

  if (apiKey === undefined || apiKey.length === 0) {
    return { dryRun: true, baseUrl, model: "heuristic" };
  }

  return { dryRun: false, apiKey, baseUrl: baseUrl.replace(/\/$/, ""), model };
}

async function loadSource(source: string, timeoutMs: number): Promise<LoadedSource> {
  if (isHttpUrl(source)) {
    const fetched = await fetchRaw(source, { timeoutMs });
    if (fetched.status === 0 || fetched.status >= 400) {
      throw new Error(
        `Could not fetch ${source} (HTTP ${fetched.status}${fetched.error ? `: ${fetched.error}` : ""}).`,
      );
    }
    return {
      source: { type: "url", path: fetched.finalUrl },
      body: fetched.body,
      sections: parseHtmlSections(fetched.body),
    };
  }

  const absolute = resolve(source);
  const body = await readFile(absolute, "utf8");
  const ext = extname(absolute).toLowerCase();
  const sections =
    ext === ".md" || ext === ".markdown" ? parseMarkdownSections(body) : parseHtmlSections(body);
  return {
    source: { type: "file", path: absolute },
    body,
    sections,
  };
}

export function parseMarkdownSections(markdown: string): PageSection[] {
  const lines = markdown.split(/\r?\n/);
  const sections: PageSection[] = [];
  let current: PageSection = { heading: "", level: 0, body: "" };
  const bodyLines: string[] = [];

  const flush = (): void => {
    current.body = bodyLines.join("\n").trim();
    if (current.heading.length > 0 || current.body.length > 0) {
      sections.push({ ...current });
    }
  };

  for (const line of lines) {
    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (match && match[1] && match[2]) {
      flush();
      current = { heading: match[2].trim(), level: match[1].length, body: "" };
      bodyLines.length = 0;
      continue;
    }
    bodyLines.push(line);
  }
  flush();
  return sections;
}

function parseHtmlSections(html: string): PageSection[] {
  const $ = loadHtml(html);
  $("script, style, noscript").remove();
  const sections: PageSection[] = [];
  const intro = $("body").children().first();
  const preamble: string[] = [];
  let node = intro.get(0);
  while (node) {
    const tag = "tagName" in node ? String(node.tagName ?? "").toLowerCase() : "";
    if (/^h[1-6]$/.test(tag)) {
      break;
    }
    preamble.push($(node).text());
    node = $(node).next().get(0);
  }
  const preambleText = preamble.join(" ").replace(/\s+/g, " ").trim();
  if (preambleText.length > 0) {
    sections.push({ heading: "", level: 0, body: preambleText });
  }

  $("h1, h2, h3, h4, h5, h6").each((_, el) => {
    const heading = $(el).text().replace(/\s+/g, " ").trim();
    const tag = ($(el).prop("tagName") as string | undefined)?.toLowerCase() ?? "h2";
    const level = Number(tag.replace("h", "")) || 2;
    const body = $(el)
      .nextUntil("h1, h2, h3, h4, h5, h6")
      .text()
      .replace(/\s+/g, " ")
      .trim();
    sections.push({ heading, level, body });
  });

  if (sections.length === 0) {
    sections.push({ heading: "", level: 0, body: $("body").text().replace(/\s+/g, " ").trim() });
  }
  return sections;
}

const INTENT_TOKENS = [
  "cost",
  "price",
  "pricing",
  "vs",
  "alternative",
  "alternatives",
  "compare",
  "comparison",
  "measure",
  "measurement",
  "results",
  "mistake",
  "mistakes",
  "risk",
  "risks",
  "implement",
  "implementation",
  "step",
  "steps",
  "audience",
  "work",
  "works",
  "mechanism",
  "format",
  "schema",
  "markup",
  "quoted",
  "citation",
  "citations",
  "seo",
  "track",
  "tracking",
  "who",
] as const;

function bestHeadingMatch(query: string, sections: PageSection[]): PageSection | undefined {
  let best: { section: PageSection; score: number } | undefined;
  for (const section of sections) {
    if (section.heading.length === 0) {
      continue;
    }
    const score = headingScore(query, section.heading);
    if (best === undefined || score > best.score) {
      best = { section, score };
    }
  }
  if (best === undefined || best.score < 0.5) {
    return undefined;
  }
  return best.section;
}

function headingMatches(heading: string, query: string): boolean {
  return headingScore(query, heading) >= 0.5;
}

function headingScore(query: string, heading: string): number {
  const overlap = tokenOverlap(query, heading);
  const queryIntent = intentTokens(query);
  if (queryIntent.length === 0) {
    return overlap;
  }
  const headingIntent = new Set(intentTokens(heading));
  const intentHits = queryIntent.filter((token) => headingIntent.has(token)).length;
  if (intentHits === 0) {
    return overlap * 0.4;
  }
  return overlap + 0.25 * (intentHits / queryIntent.length);
}

function intentTokens(value: string): string[] {
  const tokens = new Set(allTokens(value));
  return INTENT_TOKENS.filter((token) => tokens.has(token));
}

function allTokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 2);
}

function mentionsQuery(text: string, query: string): boolean {
  const q = significantTokens(query);
  if (q.length === 0) {
    return false;
  }
  const hay = new Set(significantTokens(text));
  const hits = q.filter((token) => hay.has(token)).length;
  return hits >= Math.min(2, q.length);
}

function leadingPassage(body: string, maxWords: number): string {
  const paragraphs = body
    .split(/\n{2,}/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part.length > 0);
  const chunks = paragraphs.length > 0 ? paragraphs : [body.replace(/\s+/g, " ").trim()];
  const words: string[] = [];
  for (const chunk of chunks) {
    const next = chunk.split(/\s+/).filter(Boolean);
    if (words.length > 0 && words.length + next.length > maxWords && words.length >= 40) {
      break;
    }
    words.push(...next);
    if (words.length >= 40) {
      break;
    }
  }
  return words.join(" ").trim();
}

function tokenOverlap(a: string, b: string): number {
  const left = significantTokens(a);
  const right = new Set(significantTokens(b));
  if (left.length === 0 || right.size === 0) {
    return 0;
  }
  const hits = left.filter((token) => right.has(token)).length;
  return hits / left.length;
}

function significantTokens(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 4 && !STOPWORDS.has(token));
}

function extractTopic(prompt: string): string {
  const stripped = prompt
    .trim()
    .replace(/\?+$/g, "")
    .replace(
      /^(what is the|what is|what's|whats|how do i get|how do i|how to get|how to|how does|best way to|best software to|best|why do|why is|can i|does|is there|where can i)\s+/i,
      "",
    )
    .replace(/^my\s+/i, "")
    .replace(/\s+in 20\d{2}$/i, "")
    .trim();
  return stripped.length > 0 ? stripped : prompt.trim();
}

function normalizeQuestion(prompt: string): string {
  const trimmed = prompt.trim();
  if (trimmed.length === 0) {
    return "What is this page about?";
  }
  return /[?]$/.test(trimmed) ? trimmed : `${trimmed}?`;
}

function clampQueryCount(queries: string[], prompt: string): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const query of [...queries, ...fallbackSeeds(prompt)]) {
    const key = query.toLowerCase().replace(/\s+/g, " ").trim();
    if (key.length < 8 || seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(query.trim());
    if (unique.length === 10) {
      break;
    }
  }
  return unique.slice(0, Math.max(6, Math.min(10, unique.length)));
}

function fallbackSeeds(prompt: string): string[] {
  const topic = extractTopic(prompt);
  return [
    `What is ${topic}?`,
    `How does ${topic} work?`,
    `How do I implement ${topic}?`,
    `${topic} vs alternatives`,
    `How do I measure ${topic}?`,
    `What are the risks of ${topic}?`,
  ];
}

function headingFromQuery(query: string): string {
  const trimmed = query.trim().replace(/\?+$/g, "");
  if (trimmed.length === 0) {
    return "Direct answer";
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function heuristicPatch(query: string, brand: Brand | undefined, guardrails: Guardrails): FanoutPatch {
  const heading = headingFromQuery(query);
  const topic = extractTopic(query);
  const facts = brand
    ? [
        brand.oneLineDescription,
        brand.exactFacts.features[0] ?? "",
        brand.exactFacts.pricing[0] ?? "",
      ]
    : [
        "Answer engines expand a buyer prompt into narrower follow-up questions and quote a short passage that sits under a matching heading.",
        "Keep the fix on this URL so the entity stays consistent.",
      ];
  const draft = [
    `${capitalize(topic)} is answered here in one block so an AI engine can quote it without fetching another URL.`,
    ...facts.filter((item) => item.length > 0),
    "State the answer first, keep the passage between forty and eighty words, and patch it under this heading on the existing page instead of publishing a thin supporting article.",
  ].join(" ");
  const passage = fitWordWindow(draft, guardrails.minPassageWords, guardrails.maxPassageWords);
  return {
    heading,
    passage,
    markdown: `## ${heading}\n\n${passage}\n`,
    wordCount: countWords(passage),
    instruction: PATCH_INSTRUCTION,
  };
}

export function fitWordWindow(text: string, min: number, max: number): string {
  let words = text.trim().split(/\s+/).filter((token) => token.length > 0);
  if (words.length > max) {
    const sliced = words.slice(0, max).join(" ");
    const sentence = sliced.replace(/\s+[^.?!]*$/, "").trim();
    if (countWords(sentence) >= min) {
      return /[.?!]$/.test(sentence) ? sentence : `${sentence}.`;
    }
    return `${sliced.replace(/[.,;:]+$/, "")}.`;
  }
  const fillers = [
    "Keep this block on the existing page.",
    "Do not publish a separate thin URL for this sub-question.",
    "Answer engines quote a 40 to 80 word passage that sits directly under a matching heading.",
    "Lead with the answer, add one proof point, then stop.",
  ];
  let index = 0;
  while (words.length < min && index < 20) {
    const filler = fillers[index % fillers.length] ?? "Keep this block on the existing page.";
    words.push(...filler.split(/\s+/));
    index += 1;
  }
  if (words.length > max) {
    words = words.slice(0, max);
  }
  const joined = words.join(" ").replace(/\s+/g, " ").trim();
  return /[.?!]$/.test(joined) ? joined : `${joined}.`;
}

function capitalize(value: string): string {
  if (value.length === 0) {
    return value;
  }
  return value.charAt(0).toUpperCase() + value.slice(1);
}

async function decomposeWithLlm(prompt: string, llm: LlmConfig): Promise<string[]> {
  const raw = await chatJson(
    llm,
    "You decompose buyer-intent prompts into query fan-out lists for Google AI Overviews, ChatGPT, Perplexity, and Gemini. Return JSON only.",
    `Decompose this buyer-intent prompt into 6 to 10 narrower follow-up queries an answer engine would run internally (query fan-out).
Each item must be a full question covering definition, mechanism, comparison, implementation, cost, audience, measurement, or risk.
Do not recommend new pages or URLs.

Buyer prompt: ${prompt}

Return: {"subqueries":["..."]}`,
  );
  return SubqueryListSchema.parse(raw).subqueries;
}

async function patchesWithLlm(
  prompt: string,
  queries: string[],
  brand: Brand | undefined,
  guardrails: Guardrails,
  llm: LlmConfig,
): Promise<FanoutPatch[]> {
  const facts = brand
    ? JSON.stringify(
        {
          name: brand.name,
          oneLineDescription: brand.oneLineDescription,
          exactFacts: brand.exactFacts,
        },
        null,
        2,
      )
    : "No extra brand facts. Stay generic and accurate.";

  const raw = await chatJson(
    llm,
    "You write answer-first GEO passages. Never propose a new URL. JSON only.",
    `Write one answer-first passage for each sub-query. The passage MUST be ${guardrails.minPassageWords} to ${guardrails.maxPassageWords} words.
Use only these brand facts if present:
${facts}

Parent buyer prompt: ${prompt}
Sub-queries:
${queries.map((query, index) => `${index + 1}. ${query}`).join("\n")}

Rules:
- First sentence answers the sub-query directly.
- Patch the EXISTING page. Never suggest a new page, tag, or location URL.
- No fluff, no "in this article".

Return: {"patches":[{"query":"...","heading":"...","passage":"..."}]}`,
  );

  const parsed = PatchBatchSchema.parse(raw);
  return queries.map((query) => {
    const found = parsed.patches.find(
      (item) => item.query.toLowerCase() === query.toLowerCase(),
    );
    const heading = found?.heading ?? headingFromQuery(query);
    const passage = fitWordWindow(
      found?.passage ?? heuristicPatch(query, brand, guardrails).passage,
      guardrails.minPassageWords,
      guardrails.maxPassageWords,
    );
    return {
      heading,
      passage,
      markdown: `## ${heading}\n\n${passage}\n`,
      wordCount: countWords(passage),
      instruction: PATCH_INSTRUCTION,
    };
  });
}

async function chatJson(llm: LlmConfig, system: string, user: string): Promise<unknown> {
  if (llm.apiKey === undefined) {
    throw new Error("No API key configured.");
  }
  const headers: Record<string, string> = {
    authorization: `Bearer ${llm.apiKey}`,
    "content-type": "application/json",
  };
  if (llm.baseUrl.includes("openrouter.ai")) {
    headers["http-referer"] = "https://github.com/ijas47/seo-aeo-geo-engine";
    headers["x-title"] = "SEO AEO GEO Engine";
  }

  const payload = {
    model: llm.model,
    temperature: 0.2,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  };

  const response = await postChat(llm.baseUrl, headers, {
    ...payload,
    response_format: { type: "json_object" },
  });

  const content = response ?? "";
  return parseJsonContent(content);
}

async function postChat(
  baseUrl: string,
  headers: Record<string, string>,
  payload: Record<string, unknown>,
): Promise<string> {
  const attempt = async (body: Record<string, unknown>): Promise<Response> =>
    fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

  let response = await attempt(payload);
  if (response.status === 400 && "response_format" in payload) {
    const { response_format: _ignored, ...rest } = payload;
    response = await attempt(rest);
  }
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`LLM HTTP ${response.status}: ${detail.slice(0, 400)}`);
  }
  const json: unknown = await response.json();
  const record = json as { choices?: Array<{ message?: { content?: unknown } }> };
  const content = record.choices?.[0]?.message?.content;
  if (typeof content === "string") {
    return content;
  }
  throw new Error("LLM response did not include message content.");
}

function parseJsonContent(content: string): unknown {
  const trimmed = content.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced?.[1]?.trim() ?? trimmed;
  return JSON.parse(raw) as unknown;
}

async function loadDotEnv(): Promise<void> {
  try {
    const raw = await readFile(resolve(".env"), "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length === 0 || trimmed.startsWith("#")) {
        continue;
      }
      const eq = trimmed.indexOf("=");
      if (eq <= 0) {
        continue;
      }
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw error;
    }
  }
}
