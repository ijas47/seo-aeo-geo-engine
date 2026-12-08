import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { loadGa4Report, type Ga4Report, type LoadGa4Options } from "../connectors/ga4.js";
import {
  loadGscReport,
  type GscReport,
  type LoadGscOptions,
} from "../connectors/gsc.js";
import { createLinearReviewIssue, type LinearIssueResult } from "../connectors/linear.js";
import { loadHtml } from "../lib/crawler.js";
import { loadDotEnv } from "../lib/env.js";
import {
  buildArticleJsonLd,
  buildFaqPageJsonLd,
  canonicalOrigin,
  type SiteConfig,
} from "../schemas/entity-graph.js";
import {
  fitWordWindow,
  runFanoutAnalyzer,
  type FanoutPatch,
  type FanoutReport,
} from "./fanout-analyzer.js";

const execFileAsync = promisify(execFile);
const CLT_GIT = "/Library/Developer/CommandLineTools/usr/bin/git";

export interface DailyLoopOptions {
  config: SiteConfig;
  date?: string;
  dryRun?: boolean;
  skipGit?: boolean;
  skipLinear?: boolean;
  contentDir?: string;
  gsc?: LoadGscOptions;
  ga4?: LoadGa4Options;
  fanoutDryRun?: boolean;
}

export interface StagedArticle {
  query: string;
  title: string;
  slug: string;
  path: string;
  url: string;
  markdown: string;
}

export interface StagedFix {
  page: string;
  query: string;
  path: string;
  reason: string;
  fanout: FanoutReport;
  patchesApplied: number;
}

export interface DailyLoopReport {
  date: string;
  branch: string;
  autoPublish: false;
  mergedToMain: false;
  caps: {
    maxNewPagesPerDay: number;
    maxPageFixesPerDay: number;
  };
  newArticle?: StagedArticle;
  pageFix?: StagedFix;
  gsc?: Pick<GscReport, "source" | "decayCandidates" | "strikingDistance" | "warnings" | "range">;
  ga4?: Pick<Ga4Report, "source" | "organicGoogle" | "aiReferrals" | "warnings">;
  linear: LinearIssueResult;
  git: {
    originalBranch?: string;
    createdBranch: boolean;
    committed: boolean;
    skipped: boolean;
    reason?: string;
  };
  warnings: string[];
}

export async function runDailyLoop(options: DailyLoopOptions): Promise<DailyLoopReport> {
  await loadDotEnv();
  const config = options.config;
  assertCaps(config);
  const date = options.date ?? formatIsoDate(new Date());
  const branch = `seo-loop/${date}`;
  const contentDir = resolve(options.contentDir ?? "content");
  const dryRun = options.dryRun === true;
  const warnings: string[] = [];

  const gsc = await optionalGsc(options.gsc, warnings);
  const ga4 = await optionalGa4(options.ga4, warnings);

  const newArticle =
    config.guardrails.maxNewPagesPerDay === 1
      ? draftNewArticle(config, gsc, date, contentDir)
      : undefined;
  const pageFix =
    config.guardrails.maxPageFixesPerDay === 1
      ? await draftPageFix({
          config,
          gsc,
          contentDir,
          dryRun,
          fanoutDryRun: options.fanoutDryRun === true,
          warnings,
        })
      : undefined;

  if (newArticle === undefined) {
    warnings.push("Skipped the new article because maxNewPagesPerDay is 0.");
  }
  if (pageFix === undefined && config.guardrails.maxPageFixesPerDay === 1) {
    warnings.push("Skipped the page fix because no decaying or striking-distance URL was available.");
  }

  const written: string[] = [];
  if (!dryRun) {
    if (newArticle) {
      await writeText(newArticle.path, newArticle.markdown);
      written.push(newArticle.path);
    }
    if (pageFix) {
      const patched = applyPatchesToMarkdown(
        await readMaybe(pageFix.path),
        pageFix.fanout.patches,
        newArticle,
        config,
      );
      await writeText(pageFix.path, patched);
      written.push(pageFix.path);
    }
  }

  const git = dryRun || options.skipGit === true
    ? {
        createdBranch: false,
        committed: false,
        skipped: true,
        reason: dryRun ? "dry-run: no git writes" : "git staging disabled",
      }
    : await stageOnBranch(branch, written, date, warnings);

  const linear = dryRun || options.skipLinear === true
    ? {
        created: false,
        skipped: true,
        reason: dryRun ? "dry-run: Linear skipped" : "Linear skipped by flag",
      }
    : await createLinearReviewIssue({
        title: `SEO/GEO daily loop ${date}: 1 new page + 1 fix`,
        description: linearBody({
          date,
          branch,
          git,
          ...(newArticle !== undefined ? { newArticle } : {}),
          ...(pageFix !== undefined ? { pageFix } : {}),
          ...(gsc !== undefined ? { gsc } : {}),
          ...(ga4 !== undefined ? { ga4 } : {}),
        }),
        branch,
      });

  const report: DailyLoopReport = {
    date,
    branch,
    autoPublish: false,
    mergedToMain: false,
    caps: {
      maxNewPagesPerDay: config.guardrails.maxNewPagesPerDay,
      maxPageFixesPerDay: config.guardrails.maxPageFixesPerDay,
    },
    linear,
    git,
    warnings,
  };
  if (newArticle) {
    report.newArticle = newArticle;
  }
  if (pageFix) {
    report.pageFix = pageFix;
  }
  if (gsc) {
    report.gsc = {
      source: gsc.source,
      decayCandidates: gsc.decayCandidates.slice(0, 10),
      strikingDistance: gsc.strikingDistance.slice(0, 10),
      warnings: gsc.warnings,
      range: gsc.range,
    };
  }
  if (ga4) {
    report.ga4 = {
      source: ga4.source,
      organicGoogle: ga4.organicGoogle,
      aiReferrals: ga4.aiReferrals,
      warnings: ga4.warnings,
    };
  }
  return report;
}

function assertCaps(config: SiteConfig): void {
  if (config.guardrails.autoPublish !== false) {
    throw new Error("autoPublish must be false. The daily loop stages a branch and never merges to main.");
  }
  if (config.guardrails.maxNewPagesPerDay > 1 || config.guardrails.maxPageFixesPerDay > 1) {
    throw new Error("Daily cap is 1 new page and 1 existing-page fix.");
  }
}

function draftNewArticle(
  config: SiteConfig,
  gsc: GscReport | undefined,
  date: string,
  contentDir: string,
): StagedArticle {
  const query = pickPainkillerQuery(config, gsc);
  const slug = slugify(query);
  const title = headingFromQuery(query);
  const url = `${canonicalOrigin(config.brand.canonicalUrl)}/${slug}`;
  const path = join(contentDir, `${date}-${slug}.md`);
  const markdown = renderProblemFirstArticle(config, query, title, url, date);
  return { query, title, slug, path, url, markdown };
}

async function draftPageFix(input: {
  config: SiteConfig;
  gsc: GscReport | undefined;
  contentDir: string;
  dryRun: boolean;
  fanoutDryRun: boolean;
  warnings: string[];
}): Promise<StagedFix | undefined> {
  const target = pickFixTarget(input.gsc);
  if (!target) {
    return undefined;
  }
  const slug = slugify(target.page);
  const path = join(input.contentDir, "fixes", `${slug}.md`);
  let source = path;
  if (existsSync(path)) {
    source = path;
  } else if (existsSync(target.page)) {
    source = target.page;
  } else if (/^https?:\/\//i.test(target.page)) {
    if (input.dryRun) {
      source = await writeDryRunStub(slug, target.page, target.query, input.config);
      input.warnings.push(`Dry-run: did not fetch ${target.page}; analyzing a generated stub.`);
    } else {
      try {
        const markdown = await urlToMarkdown(target.page);
        await writeText(path, markdown);
        source = path;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        input.warnings.push(`Could not fetch ${target.page}: ${message}. Writing a stub to patch.`);
        await writeText(path, stubPage(target.page, target.query, input.config));
        source = path;
      }
    }
  } else if (!input.dryRun) {
    await writeText(path, stubPage(target.page, target.query, input.config));
    source = path;
  } else {
    source = await writeDryRunStub(slug, target.page, target.query, input.config);
    input.warnings.push(`Dry-run: ${target.page} has no local file; analyzing a generated stub.`);
  }

  let fanout: FanoutReport;
  try {
    fanout = await runFanoutAnalyzer({
      prompt: target.query,
      source,
      config: input.config,
      ...(input.fanoutDryRun || input.dryRun ? { dryRun: true } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    input.warnings.push(`Fan-out skipped for ${target.page}: ${message}`);
    fanout = emptyFanout(target.query, source);
  }

  return {
    page: target.page,
    query: target.query,
    path: existsSync(path) ? path : source,
    reason: target.reason,
    fanout,
    patchesApplied: fanout.patches.length,
  };
}

function pickPainkillerQuery(config: SiteConfig, gsc: GscReport | undefined): string {
  const pool: Array<{ query: string; score: number }> = [];
  for (const prompt of config.trackedPrompts) {
    if (!isPainkillerQuery(prompt) || isVanityQuery(prompt, config.brand.name)) {
      continue;
    }
    pool.push({ query: prompt, score: 10 });
  }
  for (const hit of gsc?.strikingDistance ?? []) {
    if (!isPainkillerQuery(hit.query) || isVanityQuery(hit.query, config.brand.name)) {
      continue;
    }
    pool.push({ query: hit.query, score: 50 + hit.missedClicks });
  }
  pool.sort((a, b) => b.score - a.score);
  const winner = pool[0]?.query;
  if (winner) {
    return winner;
  }
  const fallback = config.trackedPrompts.find(
    (prompt) => isPainkillerQuery(prompt) && !isVanityQuery(prompt, config.brand.name),
  );
  if (fallback) {
    return fallback;
  }
  throw new Error(
    "No high-intent painkiller query found. Add a trackedPrompt like \"how to [solve pain]\", \"[competitor] alternative\", or \"[workflow] for [persona]\".",
  );
}

export function isPainkillerQuery(query: string): boolean {
  return (
    /\bhow to\b/i.test(query) ||
    /\bhow do (i|you|we)\b/i.test(query) ||
    /\balternative(s)?\b/i.test(query) ||
    /\bvs\b|\bversus\b/i.test(query) ||
    /\bfor (agencies|founders|saas|startups|marketers|developers|operators|teams|persona)\b/i.test(
      query,
    ) ||
    /\bworkflow\b/i.test(query) ||
    /\bbest way\b/i.test(query)
  );
}

export function isVanityQuery(query: string, brandName: string): boolean {
  if (
    /\bannounc(e|ing|ement)\b/i.test(query) ||
    /\bwe(?:'re| are) (launching|excited|proud|thrilled)\b/i.test(query) ||
    /\bour (product|company|team|journey)\b/i.test(query) ||
    /\bwhat we shipped\b/i.test(query)
  ) {
    return true;
  }
  const stripped = query.toLowerCase().replace(/[^a-z0-9\s]+/g, " ").trim();
  return stripped === brandName.toLowerCase();
}

function pickFixTarget(
  gsc: GscReport | undefined,
): { page: string; query: string; reason: string } | undefined {
  const decay = gsc?.decayCandidates[0];
  if (decay) {
    return {
      page: decay.page,
      query: queryForPage(gsc, decay.page) ?? `Why is ${decay.page} losing search clicks?`,
      reason: decay.reason,
    };
  }
  const strike = gsc?.strikingDistance[0];
  if (strike?.page) {
    return { page: strike.page, query: strike.query, reason: strike.reason };
  }
  if (strike) {
    return {
      page: slugToLocalHint(strike.query),
      query: strike.query,
      reason: strike.reason,
    };
  }
  return undefined;
}

function queryForPage(gsc: GscReport | undefined, page: string): string | undefined {
  const match = gsc?.strikingDistance.find((item) => item.page === page);
  return match?.query;
}

function slugToLocalHint(query: string): string {
  return join("content", `${slugify(query)}.md`);
}

function renderProblemFirstArticle(
  config: SiteConfig,
  query: string,
  title: string,
  url: string,
  date: string,
): string {
  const brand = config.brand;
  const guardrails = config.guardrails;
  const competitor = config.competitors[0] ?? "generic SEO platforms";
  const persona = inferPersona(query);
  const topic = title.replace(/\?+$/, "");

  const lede = fitWordWindow(
    `${capitalize(topic)} starts with a crawler-visible answer, not a brand announcement. ${brand.oneLineDescription} ${brand.exactFacts.features[0] ?? ""} Publish one problem-first page, keep the passage between forty and eighty words, and stage it as a pull request so nothing ships without review.`,
    guardrails.minPassageWords,
    guardrails.maxPassageWords,
  );
  const what = fitWordWindow(
    `${topic} is the job a buyer types into Google, ChatGPT, Perplexity, or Gemini when the current stack is failing. ${brand.name} answers that job with ${brand.exactFacts.features[1] ?? brand.exactFacts.features[0]}. Keep pricing and features identical to the entity graph so answer engines do not quote a conflicting fact.`,
    guardrails.minPassageWords,
    guardrails.maxPassageWords,
  );
  const how = fitWordWindow(
    `Start by stating the outcome in the first sentence, then add one proof point from live facts. ${brand.exactFacts.features[2] ?? brand.exactFacts.features[0]}. ${brand.exactFacts.pricing[0]}. Do not spin a second URL for a sub-question; patch a 40 to 80 word block under a matching H2 on this page.`,
    guardrails.minPassageWords,
    guardrails.maxPassageWords,
  );
  const vs = fitWordWindow(
    `${competitor} is built for bulk on-page briefs. ${brand.name} is built for a daily cap of one new page and one decay or fan-out fix, with verify-first outreach and PR-only staging. ${brand.exactFacts.pricing[1] ?? brand.exactFacts.pricing[0]}. Choose the tool that matches the publishing cadence you can actually review.`,
    guardrails.minPassageWords,
    guardrails.maxPassageWords,
  );
  const workflow = fitWordWindow(
    `For ${persona}, the loop is: pick one painkiller query, draft answer-first H2s, compare alternatives in a table, and attach Article plus FAQPage JSON-LD from the same brand facts. Then fix one decaying URL the same day. ${brand.exactFacts.locations[0] ?? ""} is the operating base; the git branch is the review surface, not production.`,
    guardrails.minPassageWords,
    guardrails.maxPassageWords,
  );

  const faqs = [
    {
      question: `How do I ${topic.replace(/^how (to|do i) /i, "").replace(/\?+$/, "")}?`,
      answer: how,
    },
    {
      question: `${brand.name} vs ${competitor}: which should I use?`,
      answer: vs,
    },
    {
      question: `What does ${brand.name} cost?`,
      answer: fitWordWindow(
        `${brand.exactFacts.pricing.join(" ")} There is no usage-based content generation fee because the engine refuses to publish more than one new page and one fix per day. Keep autoPublish false and review the seo-loop branch before anything goes live.`,
        guardrails.minPassageWords,
        guardrails.maxPassageWords,
      ),
    },
  ];

  const articleJson = buildArticleJsonLd({
    brand,
    guardrails,
    headline: title,
    url,
    datePublished: date,
    description: lede,
    passage: lede,
  });
  const faqJson = buildFaqPageJsonLd({ brand, guardrails, items: faqs, url });

  const rows = [
    ["Option", "Best for", "Caveat"],
    [brand.name, `Daily 1+1 SEO/GEO with ${persona}`, "Requires a human review of the staged branch"],
    [competitor, "High-volume content briefs", "Easy to over-publish thin pages"],
    [
      config.competitors[1] ?? "In-house docs only",
      "When the entity graph is already consistent",
      "No decay loop or AI-crawler audit",
    ],
  ];

  return `---
title: ${yamlEscape(title)}
slug: ${slugify(query)}
canonical: ${url}
date: ${date}
query: ${yamlEscape(query)}
autoPublish: false
---

# ${title}

${lede}

## What ${topic.replace(/^how (to|do i) /i, "")} actually means

${what}

## How to do it without thin pages

${how}

## ${brand.name} vs ${competitor}

${vs}

${markdownTable(rows)}

## Workflow for ${persona}

${workflow}

## FAQ

${faqs.map((item) => `### ${item.question}\n\n${item.answer}`).join("\n\n")}

<script type="application/ld+json">
${JSON.stringify(articleJson, null, 2)}
</script>

<script type="application/ld+json">
${JSON.stringify(faqJson, null, 2)}
</script>
`;
}

function applyPatchesToMarkdown(
  existing: string,
  patches: FanoutPatch[],
  newArticle: StagedArticle | undefined,
  config: SiteConfig,
): string {
  let output = existing.trimEnd();
  if (output.length === 0) {
    output = `# Existing page fix\n`;
  }
  for (const patch of patches) {
    if (output.toLowerCase().includes(`## ${patch.heading.toLowerCase()}`)) {
      continue;
    }
    output += `\n\n${patch.markdown.trim()}\n`;
  }
  const home = canonicalOrigin(config.brand.canonicalUrl);
  const links = [
    `[${config.brand.name}](${home})`,
    newArticle ? `[${newArticle.title}](${newArticle.url})` : undefined,
  ].filter((item): item is string => item !== undefined);
  if (!/## Internal links/i.test(output)) {
    output += `\n\n## Internal links\n\nRelated: ${links.join(" · ")}\n`;
  }
  return `${output.trimEnd()}\n`;
}

async function urlToMarkdown(url: string): Promise<string> {
  const { fetchRaw } = await import("../lib/crawler.js");
  const fetched = await fetchRaw(url);
  if (fetched.status === 0 || fetched.status >= 400) {
    throw new Error(`HTTP ${fetched.status}`);
  }
  const $ = loadHtml(fetched.body);
  $("script, style, noscript").remove();
  const parts: string[] = [`# ${$("h1").first().text().trim() || url}\n`];
  $("h2, h3, p").each((_, el) => {
    const tag = String($(el).prop("tagName") ?? "").toLowerCase();
    const text = $(el).text().replace(/\s+/g, " ").trim();
    if (text.length === 0) {
      return;
    }
    if (tag === "h2") {
      parts.push(`## ${text}\n`);
    } else if (tag === "h3") {
      parts.push(`### ${text}\n`);
    } else {
      parts.push(`${text}\n`);
    }
  });
  return parts.join("\n");
}

function stubPage(page: string, query: string, config: SiteConfig): string {
  return `# ${query}

This file was staged by the daily 1+1 loop to patch ${page} on ${config.brand.name}.
Replace this stub with the live page copy, then keep the 40–80 word answer blocks below.

`;
}

async function writeDryRunStub(
  slug: string,
  page: string,
  query: string,
  config: SiteConfig,
): Promise<string> {
  const path = join(tmpdir(), "seo-aeo-geo-engine", "dry-run", `${slug}.md`);
  await writeText(path, stubPage(page, query, config));
  return path;
}

function emptyFanout(prompt: string, source: string): FanoutReport {
  return {
    prompt,
    source: { type: "file", path: source },
    mode: "dry-run",
    jsExecuted: false,
    subqueries: [],
    patches: [],
    summary: { ANSWERED: 0, PARTLY: 0, MISSING: 0 },
    antiScaledContent: "Fan-out did not run; the page source could not be loaded.",
    warnings: ["Fan-out analyzer did not run."],
  };
}

async function optionalGsc(
  options: LoadGscOptions | undefined,
  warnings: string[],
): Promise<GscReport | undefined> {
  try {
    return await loadGscReport(options ?? {});
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnings.push(`GSC skipped: ${message}`);
    return undefined;
  }
}

async function optionalGa4(
  options: LoadGa4Options | undefined,
  warnings: string[],
): Promise<Ga4Report | undefined> {
  if (options?.csv === undefined && options?.json === undefined) {
    try {
      return await loadGa4Report(options ?? {});
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`GA4 skipped: ${message}`);
      return undefined;
    }
  }
  try {
    return await loadGa4Report(options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnings.push(`GA4 skipped: ${message}`);
    return undefined;
  }
}

async function stageOnBranch(
  branch: string,
  files: string[],
  date: string,
  warnings: string[],
): Promise<DailyLoopReport["git"]> {
  if (files.length === 0) {
    return {
      createdBranch: false,
      committed: false,
      skipped: true,
      reason: "No files to stage.",
    };
  }
  if (!(await gitOk())) {
    return {
      createdBranch: false,
      committed: false,
      skipped: true,
      reason: "Not a git repository.",
    };
  }

  const originalBranch = (await git(["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  const existing = await git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], true);
  if (existing.code === 0) {
    throw new Error(
      `Daily cap: branch ${branch} already exists. One new page and one fix per day; do not merge it to main automatically.`,
    );
  }

  try {
    await git(["checkout", "-b", branch]);
    await git(["add", "--", ...files]);
    await git([
      "commit",
      "-m",
      `chore(seo-loop): stage 1 new page and 1 decay fix for ${date}`,
    ]);
    await git(["checkout", originalBranch]);
    return {
      originalBranch,
      createdBranch: true,
      committed: true,
      skipped: false,
      reason: `Staged on ${branch}. Not merged to ${originalBranch}.`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnings.push(`git staging failed: ${message}`);
    try {
      const current = (await git(["rev-parse", "--abbrev-ref", "HEAD"], true)).stdout.trim();
      if (current !== originalBranch) {
        await git(["checkout", originalBranch], true);
      }
    } catch {
      // leave the working tree as-is if recovery fails
    }
    return {
      originalBranch,
      createdBranch: false,
      committed: false,
      skipped: false,
      reason: message,
    };
  }
}

async function gitOk(): Promise<boolean> {
  const result = await git(["rev-parse", "--is-inside-work-tree"], true);
  return result.code === 0 && result.stdout.trim() === "true";
}

interface GitResult {
  stdout: string;
  stderr: string;
  code: number;
}

async function git(args: string[], allowFail = false): Promise<GitResult> {
  try {
    const result = await execFileAsync(gitBinary(), args, {
      env: gitEnv(),
      cwd: process.cwd(),
      maxBuffer: 2_000_000,
    });
    return { stdout: result.stdout, stderr: result.stderr, code: 0 };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; code?: number; message?: string };
    const result = {
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? err.message ?? "",
      code: typeof err.code === "number" ? err.code : 1,
    };
    if (allowFail) {
      return result;
    }
    throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  }
}

function gitBinary(): string {
  if (process.env.GIT && process.env.GIT.length > 0) {
    return process.env.GIT;
  }
  if (process.platform === "darwin" && existsSync(CLT_GIT)) {
    return CLT_GIT;
  }
  return "git";
}

function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (process.platform === "darwin" && env.DEVELOPER_DIR === undefined) {
    env.DEVELOPER_DIR = "/Library/Developer/CommandLineTools";
  }
  return env;
}

function linearBody(input: {
  date: string;
  branch: string;
  newArticle?: StagedArticle;
  pageFix?: StagedFix;
  gsc?: GscReport;
  ga4?: Ga4Report;
  git: DailyLoopReport["git"];
}): string {
  const queries = [
    input.newArticle?.query,
    input.pageFix?.query,
    ...(input.gsc?.strikingDistance.slice(0, 5).map((item) => item.query) ?? []),
  ].filter((item): item is string => Boolean(item));

  return [
    `## Daily 1+1 SEO/GEO review (${input.date})`,
    "",
    `autoPublish is **false**. Do **not** merge \`${input.branch}\` to main without a human review.`,
    "",
    `Git branch: \`${input.branch}\``,
    input.git.reason ? `Git status: ${input.git.reason}` : "",
    "",
    "### New problem-first article",
    input.newArticle
      ? `- Query: ${input.newArticle.query}\n- File: \`${input.newArticle.path}\`\n- Title: ${input.newArticle.title}`
      : "_Skipped_",
    "",
    "### Existing page fix",
    input.pageFix
      ? `- Page: ${input.pageFix.page}\n- Query: ${input.pageFix.query}\n- File: \`${input.pageFix.path}\`\n- Patches: ${input.pageFix.patchesApplied}\n- Reason: ${input.pageFix.reason}`
      : "_Skipped_",
    "",
    "### Target queries",
    ...queries.map((query) => `- ${query}`),
    "",
    "### Traffic mix",
    input.ga4
      ? `- Organic Google sessions: ${input.ga4.organicGoogle.sessions}\n- AI answer engine referrals: ${input.ga4.aiReferrals.sessions} (ChatGPT ${input.ga4.aiReferrals.byEngine.chatgpt}, Perplexity ${input.ga4.aiReferrals.byEngine.perplexity}, Gemini ${input.ga4.aiReferrals.byEngine.gemini}, Claude ${input.ga4.aiReferrals.byEngine.claude}, Copilot ${input.ga4.aiReferrals.byEngine.copilot})`
      : "_GA4 not connected_",
    "",
    "Caps: 1 new page, 1 fix, never auto-merge.",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

async function writeText(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents, "utf8");
}

async function readMaybe(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

function inferPersona(query: string): string {
  const match = /\bfor ([a-z0-9 -]+)$/i.exec(query.trim().replace(/\?+$/, ""));
  if (match?.[1]) {
    return match[1].trim();
  }
  if (/\bagenc/i.test(query)) {
    return "agencies";
  }
  if (/\bsaas|founder/i.test(query)) {
    return "SaaS founders";
  }
  return "operators";
}

function headingFromQuery(query: string): string {
  const trimmed = query.trim().replace(/\?+$/g, "");
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function slugify(value: string): string {
  const slug = value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, 80) || "daily-loop-article";
}

function capitalize(value: string): string {
  if (value.length === 0) {
    return value;
  }
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function yamlEscape(value: string): string {
  if (/[:#{}[\],&*?]|^\s|\s$/.test(value)) {
    return JSON.stringify(value);
  }
  return value;
}

function markdownTable(rows: string[][]): string {
  const header = rows[0];
  if (!header) {
    return "";
  }
  const divider = header.map(() => "---");
  const lines = [header, divider, ...rows.slice(1)].map(
    (row) => `| ${row.join(" | ")} |`,
  );
  return lines.join("\n");
}

function formatIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
