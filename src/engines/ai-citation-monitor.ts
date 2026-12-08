import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  classifyCitedUrl,
  extractUrls,
  findCompetitors,
  isOwnedUrl,
  pageMentionsBrand,
  type CitedUrlKind,
} from "../lib/brand-match.js";
import { env, loadDotEnv } from "../lib/env.js";
import {
  completePrompt,
  configuredProviders,
  type LlmProvider,
} from "../lib/llm.js";
import type { Brand, ExactFacts, SiteConfig } from "../schemas/entity-graph.js";

export type MentionStatus = "cited_with_link" | "mentioned_unlinked" | "absent";
export type FactStatus = "accurate" | "contradicted" | "omitted" | "hallucinated";

export interface CitedUrl {
  url: string;
  kind: CitedUrlKind;
}

export interface FactCheck {
  fact: string;
  category: keyof ExactFacts;
  status: FactStatus;
  evidence?: string;
}

export interface PromptVisibility {
  prompt: string;
  engine: LlmProvider;
  model: string;
  mention: MentionStatus;
  competitorsMentioned: string[];
  citedUrls: CitedUrl[];
  factChecks: FactCheck[];
  hallucinationCount: number;
  answerExcerpt: string;
  error?: string;
}

export interface ShareOfVoice {
  prompts: number;
  brand: {
    citedWithLink: number;
    mentionedUnlinked: number;
    absent: number;
    present: number;
    share: number;
  };
  competitors: Array<{ domain: string; mentioned: number; share: number }>;
}

export interface ListicleWin {
  url: string;
  kind: CitedUrlKind;
  citations: number;
  competitors: string[];
  brandPresent: boolean;
}

export interface VisibilityRun {
  id: string;
  pulledAt: string;
  mode: "live" | "fixture";
  engines: LlmProvider[];
  promptCount: number;
  results: PromptVisibility[];
  shareOfVoice: ShareOfVoice;
  topListicles: ListicleWin[];
  warnings: string[];
}

export interface VisibilityStore {
  updatedAt: string;
  runs: VisibilityRun[];
}

export interface VisibilityDelta {
  previousId?: string;
  shareOfVoiceChange: number;
  citedWithLinkChange: number;
  newListicles: string[];
  droppedListicles: string[];
  statusChanges: Array<{ prompt: string; engine: string; from: MentionStatus; to: MentionStatus }>;
}

export interface VisibilityReport {
  current: VisibilityRun;
  previous?: VisibilityRun;
  delta: VisibilityDelta;
  persistedTo?: string;
}

export interface CitationMonitorOptions {
  config: SiteConfig;
  engines?: LlmProvider[];
  limit?: number;
  fixture?: string;
  persistPath?: string;
  dryRun?: boolean;
}

const DEFAULT_STORE = "data/ai-visibility.json";
const MAX_STORED_RUNS = 24;

export async function runCitationMonitor(options: CitationMonitorOptions): Promise<VisibilityReport> {
  await loadDotEnv();
  const warnings: string[] = [];
  const dryRun = options.dryRun === true;
  const fixtures = options.fixture !== undefined ? await loadFixture(options.fixture) : [];
  const engines = resolveEngines(options.engines, fixtures, dryRun, warnings);
  const prompts = selectPrompts(options.config.trackedPrompts, fixtures, options.limit);

  const results: PromptVisibility[] = [];
  for (const engine of engines) {
    for (const prompt of prompts) {
      const fixture = fixtures.find(
        (item) => item.engine === engine && normalizePrompt(item.prompt) === normalizePrompt(prompt),
      );
      if (fixture) {
        results.push(scoreAnswer({
          prompt,
          engine,
          model: fixture.model ?? engine,
          text: fixture.answer,
          citations: fixture.citations ?? [],
          config: options.config,
        }));
        continue;
      }
      if (dryRun || options.fixture !== undefined) {
        continue;
      }
      try {
        const completion = await completePrompt({ provider: engine, prompt });
        results.push(scoreAnswer({
          prompt,
          engine,
          model: completion.model,
          text: completion.text,
          citations: completion.citations,
          config: options.config,
        }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`${engine} failed for "${prompt.slice(0, 80)}": ${message}`);
        results.push({
          prompt,
          engine,
          model: engine,
          mention: "absent",
          competitorsMentioned: [],
          citedUrls: [],
          factChecks: [],
          hallucinationCount: 0,
          answerExcerpt: "",
          error: message,
        });
      }
    }
  }

  if (results.length === 0) {
    throw new Error(
      "No AI answers to score. Pass --fixture <path> (see examples/ai-answers.json) or set OPENAI_API_KEY, GEMINI_API_KEY, PERPLEXITY_API_KEY, or OPENROUTER_API_KEY.",
    );
  }

  const pulledAt = new Date().toISOString();
  const current: VisibilityRun = {
    id: pulledAt,
    pulledAt,
    mode: options.fixture !== undefined ? "fixture" : "live",
    engines,
    promptCount: prompts.length,
    results,
    shareOfVoice: computeShareOfVoice(results, options.config.competitors),
    topListicles: rankListicles(results, options.config),
    warnings,
  };

  const persistPath = dryRun ? undefined : resolve(options.persistPath ?? env("AI_VISIBILITY_PATH") ?? DEFAULT_STORE);
  let previous: VisibilityRun | undefined;
  if (persistPath !== undefined) {
    previous = await persistRun(persistPath, current);
  } else {
    previous = undefined;
  }

  const report: VisibilityReport = {
    current,
    delta: computeDelta(current, previous),
  };
  if (previous !== undefined) {
    report.previous = previous;
  }
  if (persistPath !== undefined) {
    report.persistedTo = persistPath;
  }
  return report;
}

export function scoreAnswer(input: {
  prompt: string;
  engine: LlmProvider;
  model: string;
  text: string;
  citations: string[];
  config: SiteConfig;
}): PromptVisibility {
  const brand = input.config.brand;
  const urls = unique([...input.citations, ...extractUrls(input.text)]);
  const citedUrls: CitedUrl[] = urls.map((url) => {
    if (isOwnedUrl(url, brand)) {
      return { url, kind: "owned" };
    }
    const hostHit = findCompetitors(url, input.config.competitors);
    if (hostHit.length > 0) {
      return { url, kind: "competitor" };
    }
    return { url, kind: classifyCitedUrl(url) };
  });
  const mentioned = pageMentionsBrand(input.text, brand);
  const linked = citedUrls.some((item) => item.kind === "owned");
  const mention: MentionStatus = linked ? "cited_with_link" : mentioned ? "mentioned_unlinked" : "absent";
  const factChecks = checkFacts(input.text, brand, mention);
  const result: PromptVisibility = {
    prompt: input.prompt,
    engine: input.engine,
    model: input.model,
    mention,
    competitorsMentioned: findCompetitors(input.text, input.config.competitors),
    citedUrls,
    factChecks,
    hallucinationCount: factChecks.filter((item) => item.status === "hallucinated" || item.status === "contradicted").length,
    answerExcerpt: excerpt(input.text, 420),
  };
  return result;
}

export function checkFacts(answer: string, brand: Brand, mention: MentionStatus): FactCheck[] {
  const checks: FactCheck[] = [];
  const categories = Object.entries(brand.exactFacts) as Array<[keyof ExactFacts, string[]]>;
  const brandSentences = sentences(answer).filter((sentence) => pageMentionsBrand(sentence, brand));
  const brandWindow = brandSentences.join(" ");

  for (const [category, facts] of categories) {
    for (const fact of facts) {
      const tokens = distinctiveTokens(fact);
      if (containsTokens(answer, tokens)) {
        const check: FactCheck = { fact, category, status: "accurate" };
        const evidence = brandSentences.find((sentence) => containsTokens(sentence, tokens));
        if (evidence !== undefined) {
          check.evidence = evidence;
        }
        checks.push(check);
        continue;
      }
      if (mention === "absent") {
        checks.push({ fact, category, status: "omitted" });
        continue;
      }
      const contradiction = findContradiction(brandWindow, fact, category);
      if (contradiction) {
        checks.push({ fact, category, status: "contradicted", evidence: contradiction });
      } else {
        checks.push({ fact, category, status: "omitted" });
      }
    }
  }

  for (const hallucination of findHallucinations(brandWindow, brand)) {
    checks.push(hallucination);
  }
  return checks;
}

export function computeShareOfVoice(results: PromptVisibility[], competitors: readonly string[]): ShareOfVoice {
  let citedWithLink = 0;
  let mentionedUnlinked = 0;
  let absent = 0;
  const competitorCounts = new Map<string, number>(competitors.map((domain) => [domain, 0]));

  for (const result of results) {
    if (result.mention === "cited_with_link") {
      citedWithLink += 1;
    } else if (result.mention === "mentioned_unlinked") {
      mentionedUnlinked += 1;
    } else {
      absent += 1;
    }
    for (const domain of result.competitorsMentioned) {
      competitorCounts.set(domain, (competitorCounts.get(domain) ?? 0) + 1);
    }
  }

  const present = citedWithLink + mentionedUnlinked;
  const competitorTotal = [...competitorCounts.values()].reduce((sum, value) => sum + value, 0);
  const voice = present + competitorTotal;
  const share = (value: number): number => (voice > 0 ? round(value / voice) : 0);

  return {
    prompts: results.length,
    brand: {
      citedWithLink,
      mentionedUnlinked,
      absent,
      present,
      share: share(present),
    },
    competitors: [...competitorCounts.entries()]
      .map(([domain, mentioned]) => ({ domain, mentioned, share: share(mentioned) }))
      .sort((a, b) => b.mentioned - a.mentioned),
  };
}

export function rankListicles(results: PromptVisibility[], config: SiteConfig): ListicleWin[] {
  const map = new Map<string, ListicleWin>();
  for (const result of results) {
    for (const cited of result.citedUrls) {
      if (cited.kind === "owned" || cited.kind === "competitor" || cited.kind === "other") {
        continue;
      }
      const existing = map.get(cited.url) ?? {
        url: cited.url,
        kind: cited.kind,
        citations: 0,
        competitors: [],
        brandPresent: false,
      };
      existing.citations += 1;
      existing.brandPresent = existing.brandPresent || result.mention !== "absent";
      existing.competitors = unique([...existing.competitors, ...result.competitorsMentioned]);
      map.set(cited.url, existing);
    }
  }
  return [...map.values()]
    .sort((a, b) => b.citations - a.citations || a.url.localeCompare(b.url))
    .slice(0, 25);
}

export function listicleGapsFromRun(run: VisibilityRun): Array<{ url: string; reason: string; competitors: string[] }> {
  return run.topListicles
    .filter((item) => !item.brandPresent && item.competitors.length > 0)
    .map((item) => ({
      url: item.url,
      competitors: item.competitors,
      reason: `${item.kind} cited ${item.citations}× with ${item.competitors.join(", ")} and no brand mention.`,
    }));
}

interface FixtureAnswer {
  prompt: string;
  engine: LlmProvider;
  model?: string;
  answer: string;
  citations?: string[];
}

async function loadFixture(path: string): Promise<FixtureAnswer[]> {
  const raw = await readFile(resolve(path), "utf8");
  const parsed: unknown = JSON.parse(raw);
  const records = Array.isArray(parsed)
    ? parsed
    : parsed !== null && typeof parsed === "object" && Array.isArray((parsed as { answers?: unknown }).answers)
      ? (parsed as { answers: unknown[] }).answers
      : [];
  return records.map((item) => fixtureFromUnknown(item));
}

function fixtureFromUnknown(value: unknown): FixtureAnswer {
  if (value === null || typeof value !== "object") {
    throw new Error("Fixture entries must be objects with prompt, engine, and answer.");
  }
  const record = value as Record<string, unknown>;
  const prompt = typeof record.prompt === "string" ? record.prompt : "";
  const engine = record.engine;
  const answer = typeof record.answer === "string" ? record.answer : "";
  if (prompt.length === 0 || answer.length === 0 || !isProvider(engine)) {
    throw new Error("Each fixture answer needs prompt, engine (openai|gemini|perplexity|openrouter), and answer.");
  }
  const row: FixtureAnswer = { prompt, engine, answer };
  if (typeof record.model === "string") {
    row.model = record.model;
  }
  if (Array.isArray(record.citations)) {
    row.citations = record.citations.filter((item): item is string => typeof item === "string");
  }
  return row;
}

function isProvider(value: unknown): value is LlmProvider {
  return value === "openai" || value === "openrouter" || value === "gemini" || value === "perplexity";
}

function resolveEngines(
  requested: LlmProvider[] | undefined,
  fixtures: FixtureAnswer[],
  dryRun: boolean,
  warnings: string[],
): LlmProvider[] {
  if (requested && requested.length > 0) {
    return requested;
  }
  if (fixtures.length > 0) {
    return unique(fixtures.map((item) => item.engine));
  }
  const configured = configuredProviders();
  if (configured.length > 0) {
    return configured;
  }
  if (dryRun) {
    warnings.push("No AI API keys and no fixture engines; pass --fixture examples/ai-answers.json.");
  }
  return [];
}

function selectPrompts(tracked: string[], fixtures: FixtureAnswer[], limit?: number): string[] {
  if (fixtures.length > 0) {
    const fromFixture = unique(fixtures.map((item) => item.prompt));
    const ordered = [
      ...tracked.filter((prompt) => fromFixture.some((item) => normalizePrompt(item) === normalizePrompt(prompt))),
      ...fromFixture.filter((prompt) => !tracked.some((item) => normalizePrompt(item) === normalizePrompt(prompt))),
    ];
    return limit !== undefined ? ordered.slice(0, limit) : ordered;
  }
  return limit !== undefined ? tracked.slice(0, limit) : tracked;
}

function findContradiction(window: string, fact: string, category: keyof ExactFacts): string | undefined {
  if (window.trim().length === 0) {
    return undefined;
  }
  if (category === "pricing") {
    const money = window.match(/\$\s?\d[\d,]*(?:\.\d+)?(?:\s*\/\s*(?:mo|month|seat|site))?/gi) ?? [];
    const paid = /\b(subscription|per[- ]site saas|paid plan|\$\d)/i.test(window);
    const factIsFree = /mit|free|no per-site|no usage-based/i.test(fact);
    if (factIsFree && (money.length > 0 || paid)) {
      return money[0] ?? "paid plan mentioned";
    }
  }
  if (category === "locations") {
    const cities = window.match(/\b(new york|london|san francisco|singapore|austin|berlin|toronto|sydney)\b/gi) ?? [];
    if (cities.length > 0 && !cities.some((city) => fact.toLowerCase().includes(city.toLowerCase()))) {
      return cities[0];
    }
  }
  return undefined;
}

function findHallucinations(brandWindow: string, brand: Brand): FactCheck[] {
  if (brandWindow.trim().length === 0) {
    return [];
  }
  const allowed = `${brand.exactFacts.pricing.join(" ")} ${brand.exactFacts.features.join(" ")} ${brand.exactFacts.locations.join(" ")}`.toLowerCase();
  const found: FactCheck[] = [];
  const money = brandWindow.match(/\$\s?\d[\d,]*(?:\.\d+)?/g) ?? [];
  for (const amount of money) {
    const normalized = amount.replace(/\s+/g, "").toLowerCase();
    if (!allowed.includes(normalized)) {
      found.push({
        fact: amount,
        category: "pricing",
        status: "hallucinated",
        evidence: `Answer states ${amount} but exactFacts has no price amount.`,
      });
    }
  }
  if (/\b(closed[- ]source|proprietary saas only)\b/i.test(brandWindow) && /mit licensed/i.test(allowed)) {
    found.push({
      fact: "closed-source",
      category: "features",
      status: "hallucinated",
      evidence: "Answer calls the product closed-source; exactFacts say MIT licensed.",
    });
  }
  return found;
}

function distinctiveTokens(fact: string): string[] {
  return fact
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 4 && !STOP.has(token));
}

function containsTokens(text: string, tokens: string[]): boolean {
  if (tokens.length === 0) {
    return false;
  }
  const haystack = text.toLowerCase();
  const hits = tokens.filter((token) => haystack.includes(token)).length;
  return hits >= Math.min(tokens.length, Math.max(2, Math.ceil(tokens.length * 0.6)));
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter((part) => part.length > 0);
}

function excerpt(text: string, max: number): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length <= max ? compact : `${compact.slice(0, max - 1)}…`;
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function normalizePrompt(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function round(value: number): number {
  return Math.round(value * 10000) / 10000;
}

async function persistRun(path: string, run: VisibilityRun): Promise<VisibilityRun | undefined> {
  const store = await readStore(path);
  const previous = store.runs[store.runs.length - 1];
  store.runs.push(run);
  store.runs = store.runs.slice(-MAX_STORED_RUNS);
  store.updatedAt = run.pulledAt;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(store, null, 2)}\n`, "utf8");
  return previous;
}

async function readStore(path: string): Promise<VisibilityStore> {
  try {
    const raw = await readFile(path, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && Array.isArray((parsed as VisibilityStore).runs)) {
      return parsed as VisibilityStore;
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw error;
    }
  }
  return { updatedAt: "", runs: [] };
}

function computeDelta(current: VisibilityRun, previous: VisibilityRun | undefined): VisibilityDelta {
  if (previous === undefined) {
    return {
      shareOfVoiceChange: 0,
      citedWithLinkChange: 0,
      newListicles: current.topListicles.map((item) => item.url),
      droppedListicles: [],
      statusChanges: [],
    };
  }
  const prevUrls = new Set(previous.topListicles.map((item) => item.url));
  const currUrls = new Set(current.topListicles.map((item) => item.url));
  const statusChanges: VisibilityDelta["statusChanges"] = [];
  for (const result of current.results) {
    const prior = previous.results.find(
      (item) => item.engine === result.engine && normalizePrompt(item.prompt) === normalizePrompt(result.prompt),
    );
    if (prior && prior.mention !== result.mention) {
      statusChanges.push({
        prompt: result.prompt,
        engine: result.engine,
        from: prior.mention,
        to: result.mention,
      });
    }
  }
  const delta: VisibilityDelta = {
    previousId: previous.id,
    shareOfVoiceChange: round(current.shareOfVoice.brand.share - previous.shareOfVoice.brand.share),
    citedWithLinkChange: current.shareOfVoice.brand.citedWithLink - previous.shareOfVoice.brand.citedWithLink,
    newListicles: current.topListicles.map((item) => item.url).filter((url) => !prevUrls.has(url)),
    droppedListicles: previous.topListicles.map((item) => item.url).filter((url) => !currUrls.has(url)),
    statusChanges,
  };
  return delta;
}

const STOP = new Set([
  "that", "this", "with", "from", "have", "been", "will", "your", "their", "about",
  "into", "over", "than", "then", "them", "they", "what", "when", "where", "which",
  "open", "source", "page", "pages", "content", "engine", "tools",
]);
