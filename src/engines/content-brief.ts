import { loadSerpReport } from "../connectors/serp.js";
import { writeTextFile } from "../lib/store.js";
import type { SiteConfig } from "../schemas/entity-graph.js";
import { nextLinearIssue, type LinearIssue } from "../connectors/linear.js";
import { feedbackPromptBlock, loadFounderFeedback } from "./founder-feedback.js";

export interface ContentBrief {
  keyword: string;
  title: string;
  searchIntent: string;
  reader: string;
  outline: string[];
  factsToUse: string[];
  factsForbidden: string[];
  cta: string;
  screenshotUrl?: string;
  founderNotes: string;
  markdown: string;
  path?: string;
  linear?: LinearIssue;
}

export async function runContentBrief(options: {
  config: SiteConfig;
  keyword?: string;
  ticket?: boolean;
  serpCsv?: string;
  screenshotUrl?: string;
  outDir?: string;
  dryRun?: boolean;
}): Promise<ContentBrief> {
  let keyword = options.keyword;
  let linear: LinearIssue | undefined;
  if (!keyword && options.ticket) {
    linear = await nextLinearIssue("seo-write");
    keyword = keywordFromTicket(linear?.title ?? linear?.description ?? "");
  }
  if (!keyword) {
    throw new Error("Provide --keyword or --ticket so the brief has a target query.");
  }

  const serp = await loadSerpReport({
    ...(options.serpCsv !== undefined ? { csv: options.serpCsv } : {}),
    seeds: [keyword],
    limit: 1,
  }).catch(() => undefined);
  const paa = serp?.keywords[0]?.peopleAlsoAsk ?? [];
  const feedback = feedbackPromptBlock(await loadFounderFeedback());
  const title = titleFromKeyword(keyword);
  const factsToUse = [
    ...options.config.brand.exactFacts.pricing,
    ...options.config.brand.exactFacts.features,
    ...options.config.brand.exactFacts.locations,
  ];
  const outline = [
    `Answer "${keyword}" in the first sentence`,
    "What this actually means (no jargon)",
    "How to do it in concrete steps",
    `${options.config.brand.name} vs ${options.config.competitors[0] ?? "the usual tools"}`,
    ...paa.slice(0, 4).map((item) => `H2: ${item}`),
    "Workflow for the buyer",
    "FAQ with 40–80 word answers",
    "CTA + one screenshot of the working product",
  ];
  const cta = `Talk to us about running this loop on your site, or open a PR from the staged branch.`;
  const markdown = renderBrief({
    keyword,
    title,
    config: options.config,
    outline,
    factsToUse,
    paa,
    cta,
    feedback,
    ...(options.screenshotUrl !== undefined ? { screenshotUrl: options.screenshotUrl } : {}),
  });
  const brief: ContentBrief = {
    keyword,
    title,
    searchIntent: inferIntent(keyword),
    reader: inferReader(keyword),
    outline,
    factsToUse,
    factsForbidden: ["Do not invent prices, cities, features, or review scores."],
    cta,
    founderNotes: feedback,
    markdown,
    ...(options.screenshotUrl !== undefined ? { screenshotUrl: options.screenshotUrl } : {}),
    ...(linear !== undefined ? { linear } : {}),
  };
  if (!options.dryRun) {
    const slug = slugify(keyword);
    brief.path = await writeTextFile(
      `${options.outDir ?? "content/briefs"}/${slug}.md`,
      markdown,
    );
  }
  return brief;
}

function renderBrief(input: {
  keyword: string;
  title: string;
  config: SiteConfig;
  outline: string[];
  factsToUse: string[];
  paa: string[];
  cta: string;
  feedback: string;
  screenshotUrl?: string;
}): string {
  return `# Brief: ${input.title}

Keyword: ${input.keyword}
Brand: ${input.config.brand.name}
Canonical: ${input.config.brand.canonicalUrl}

## Reader
Someone typing this query because a current SEO/AEO stack is failing. Seventh-grade reading level. No em dashes. No "in this article".

## Facts you may repeat
${input.factsToUse.map((item) => `- ${item}`).join("\n")}

## Do not invent
Prices, locations, competitor scores, or customer stories that are not in site config.

## Outline
${input.outline.map((item, index) => `${index + 1}. ${item}`).join("\n")}

## People also ask
${input.paa.length > 0 ? input.paa.map((item) => `- ${item}`).join("\n") : "- (none from SERP)"}

## CTA
${input.cta}

${input.screenshotUrl ? `## Screenshot to embed\n${input.screenshotUrl}\n` : "## Screenshot\nCapture the working UI with `geo-engine screenshot --url <page>` and embed it.\n"}
${input.feedback ? `\n## Founder notes\n${input.feedback}\n` : ""}
## Next
\`geo-engine write --keyword "${input.keyword}"\` then \`geo-engine qa --file <draft>\`.
`;
}

export function keywordFromTicket(text: string): string {
  return text
    .replace(/\[seo-write\]\s*/i, "")
    .split("\n")[0]
    ?.replace(/^#+\s*/, "")
    .trim() ?? "";
}

export function titleFromKeyword(keyword: string): string {
  const trimmed = keyword.trim().replace(/\?+$/, "");
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/https?:\/\//g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

function inferIntent(keyword: string): string {
  if (/\bvs\b|alternative/i.test(keyword)) {
    return "commercial";
  }
  if (/\bhow\b|\bwhat\b|\bwhy\b/i.test(keyword)) {
    return "informational";
  }
  return "informational";
}

function inferReader(keyword: string): string {
  if (/agenc/i.test(keyword)) {
    return "agency operator";
  }
  if (/saas|founder/i.test(keyword)) {
    return "SaaS founder";
  }
  return "operator trying to rank and get cited";
}
