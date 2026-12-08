import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { nextLinearIssue, startLinearIssue } from "../connectors/linear.js";
import { captureScreenshot } from "../connectors/screenshot.js";
import { firstConfiguredProvider, completePrompt } from "../lib/llm.js";
import { writeTextFile } from "../lib/store.js";
import {
  buildArticleJsonLd,
  buildFaqPageJsonLd,
  canonicalOrigin,
  type SiteConfig,
} from "../schemas/entity-graph.js";
import { runContentBrief, slugify, titleFromKeyword, keywordFromTicket } from "./content-brief.js";
import { feedbackPromptBlock, loadFounderFeedback } from "./founder-feedback.js";
import { fitWordWindow } from "./fanout-analyzer.js";
import type { QaReport } from "./content-qa.js";

export interface WrittenArticle {
  keyword: string;
  title: string;
  path: string;
  markdown: string;
  qa?: QaReport;
  linearId?: string;
}

export async function runBlogWriter(options: {
  config: SiteConfig;
  keyword?: string;
  file?: string;
  ticket?: boolean;
  screenshotUrl?: string;
  contentDir?: string;
  date?: string;
  dryRun?: boolean;
  rewriteFromQa?: QaReport;
}): Promise<WrittenArticle> {
  let keyword = options.keyword;
  let linearId: string | undefined;
  if (options.ticket) {
    const ticket = await nextLinearIssue("seo-write");
    if (ticket) {
      keyword = keywordFromTicket(ticket.title);
      linearId = ticket.id;
      if (!options.dryRun) {
        await startLinearIssue(ticket.id);
      }
    }
  }
  if (options.file && existsSync(options.file) && !options.rewriteFromQa) {
    const markdown = await readFile(options.file, "utf8");
    return {
      keyword: keyword ?? "existing-draft",
      title: titleFromMarkdown(markdown),
      path: options.file,
      markdown,
      ...(linearId !== undefined ? { linearId } : {}),
    };
  }

  if (!keyword) {
    throw new Error("Provide --keyword, --file, or --ticket.");
  }

  const brief = await runContentBrief({
    config: options.config,
    keyword,
    dryRun: true,
    ...(options.screenshotUrl !== undefined ? { screenshotUrl: options.screenshotUrl } : {}),
  });
  const date = options.date ?? new Date().toISOString().slice(0, 10);
  const screenshot =
    options.screenshotUrl ??
    (await captureScreenshot(options.config.brand.canonicalUrl).catch(() => undefined))?.path;
  const markdown = options.rewriteFromQa
    ? await rewriteDraft(options.file ? await readFile(options.file, "utf8") : "", options.rewriteFromQa, options.config)
    : await draftArticle(options.config, brief.keyword, date, screenshot);

  const path = options.file ?? `${options.contentDir ?? "content"}/${date}-${slugify(keyword)}.md`;
  if (!options.dryRun) {
    await writeTextFile(path, markdown);
  }
  return {
    keyword,
    title: brief.title,
    path,
    markdown,
    ...(linearId !== undefined ? { linearId } : {}),
  };
}

async function draftArticle(
  config: SiteConfig,
  keyword: string,
  date: string,
  screenshotPath?: string,
): Promise<string> {
  const provider = firstConfiguredProvider();
  if (provider) {
    const feedback = feedbackPromptBlock(await loadFounderFeedback());
    const completion = await completePrompt({
      provider,
      system:
        "Write a readable SEO article at a 7th-grade reading level. Short sentences. No em dashes. No filler. Use only the supplied facts. First sentence answers the query. Include a comparison table, FAQ, a CTA, and one markdown image.",
      prompt: [
        `Query: ${keyword}`,
        `Brand: ${config.brand.name} ${config.brand.oneLineDescription}`,
        `Facts:\n${JSON.stringify(config.brand.exactFacts, null, 2)}`,
        `Competitors: ${config.competitors.join(", ")}`,
        `Word window per answer block: ${config.guardrails.minPassageWords}-${config.guardrails.maxPassageWords}`,
        screenshotPath ? `Embed: ![Product screenshot](${screenshotPath})` : "Embed a placeholder image.",
        feedback,
      ].join("\n"),
    });
    if (countish(completion.text) > 200) {
      return withFrontMatter(completion.text, keyword, date, config);
    }
  }
  return renderFallbackArticle(config, keyword, date, screenshotPath);
}

async function rewriteDraft(markdown: string, qa: QaReport, config: SiteConfig): Promise<string> {
  const provider = firstConfiguredProvider();
  if (provider) {
    const completion = await completePrompt({
      provider,
      system: "Fix the article so every QA failure is gone. Keep every exactFacts claim unchanged. Seventh-grade reading level. No em dashes.",
      prompt: `QA failures:\n${qa.failures.map((item) => `- ${item.check}: ${item.detail}`).join("\n")}\n\nArticle:\n${markdown}`,
    });
    if (completion.text.trim().length > 0) {
      return completion.text;
    }
  }
  let output = markdown.replace(/[—–]/g, "-");
  if (qa.failures.some((item) => item.check === "image")) {
    output += `\n\n![Workflow screenshot](${config.brand.canonicalUrl})\n`;
  }
  if (qa.failures.some((item) => item.check === "cta")) {
    output += `\n\n## Talk to us\n\nIf this loop would help your site, [talk to us](${canonicalOrigin(config.brand.canonicalUrl)}/contact) or open the staged pull request.\n`;
  }
  return output;
}

function renderFallbackArticle(
  config: SiteConfig,
  keyword: string,
  date: string,
  screenshotPath?: string,
): string {
  const title = titleFromKeyword(keyword);
  const url = `${canonicalOrigin(config.brand.canonicalUrl)}/${slugify(keyword)}`;
  const g = config.guardrails;
  const lede = fitWordWindow(
    `${title} starts with a direct answer a crawler can quote. ${config.brand.oneLineDescription} ${config.brand.exactFacts.features[0] ?? ""} Keep every price and feature identical to the brand config.`,
    g.minPassageWords,
    g.maxPassageWords,
  );
  const how = fitWordWindow(
    `Do the job in this order: pick one painkiller query, write the answer first, add a comparison table, then attach Article and FAQ JSON-LD. ${config.brand.exactFacts.features[1] ?? config.brand.exactFacts.features[0]}. ${config.brand.exactFacts.pricing[0]}.`,
    g.minPassageWords,
    g.maxPassageWords,
  );
  const vs = fitWordWindow(
    `${config.competitors[0] ?? "Bulk SEO tools"} optimize for volume. ${config.brand.name} ships one new page and one fix per day. ${config.brand.exactFacts.pricing[1] ?? config.brand.exactFacts.pricing[0]}. QA the draft before anything goes live.`,
    g.minPassageWords,
    g.maxPassageWords,
  );
  const faqs = [
    { question: keyword.endsWith("?") ? keyword : `${title}?`, answer: how },
    {
      question: `What does ${config.brand.name} cost?`,
      answer: fitWordWindow(
        `${config.brand.exactFacts.pricing.join(" ")} The cap is one new page and one fix per day so the archive stays readable.`,
        g.minPassageWords,
        g.maxPassageWords,
      ),
    },
  ];
  const articleJson = buildArticleJsonLd({
    brand: config.brand,
    guardrails: g,
    headline: title,
    url,
    datePublished: date,
    description: lede,
    passage: lede,
  });
  const faqJson = buildFaqPageJsonLd({ brand: config.brand, guardrails: g, items: faqs, url });
  const image = screenshotPath
    ? `![Product screenshot](${screenshotPath})`
    : `![Product screenshot](${config.brand.canonicalUrl})`;

  return `---
title: ${title.replace(/"/g, "'")}
slug: ${slugify(keyword)}
canonical: ${url}
date: ${date}
query: ${keyword.replace(/"/g, "'")}
---

# ${title}

${lede}

${image}

## What this actually means

${how}

## ${config.brand.name} vs ${config.competitors[0] ?? "typical SEO tools"}

${vs}

| Option | Best for | Caveat |
| --- | --- | --- |
| ${config.brand.name} | Daily 1+1 with a QA gate | Needs a reviewed publish step |
| ${config.competitors[0] ?? "Bulk writers"} | High volume briefs | Easy to ship thin pages |

## Talk to us

${config.brand.oneLineDescription} [Talk to us](${canonicalOrigin(config.brand.canonicalUrl)}) if you want this loop on your site.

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

function withFrontMatter(body: string, keyword: string, date: string, config: SiteConfig): string {
  if (body.trim().startsWith("---")) {
    return body;
  }
  return `---
title: ${titleFromKeyword(keyword).replace(/"/g, "'")}
date: ${date}
query: ${keyword.replace(/"/g, "'")}
canonical: ${canonicalOrigin(config.brand.canonicalUrl)}/${slugify(keyword)}
---

${body.trim()}
`;
}

function titleFromMarkdown(markdown: string): string {
  const h1 = markdown.match(/^#\s+(.+)$/m);
  return h1?.[1]?.trim() ?? "Draft";
}

function countish(text: string): number {
  return text.trim().split(/\s+/).length;
}
