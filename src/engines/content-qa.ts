import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import {
  findSlop,
  fleschKincaidGrade,
  hasCta,
  hasMarkdownImage,
} from "../lib/readability.js";
import { countWords, type SiteConfig } from "../schemas/entity-graph.js";
import { pageMentionsBrand } from "../lib/brand-match.js";

export interface QaFailure {
  check: string;
  detail: string;
}

export interface QaReport {
  file: string;
  passed: boolean;
  readingGrade: number;
  wordCount: number;
  failures: QaFailure[];
  passes: string[];
}

export async function runContentQa(options: {
  config: SiteConfig;
  file: string;
  markdown?: string;
}): Promise<QaReport> {
  if (!options.markdown && !existsSync(options.file)) {
    throw new Error(`Draft not found: ${options.file}`);
  }
  const markdown = options.markdown ?? (await readFile(options.file, "utf8"));
  const failures: QaFailure[] = [];
  const passes: string[] = [];
  const grade = fleschKincaidGrade(stripMarkdown(markdown));
  const words = countWords(stripMarkdown(markdown));
  const maxGrade = options.config.guardrails.maxReadingGrade;

  if (grade > maxGrade) {
    failures.push({
      check: "reading-grade",
      detail: `Grade ${grade} is above ${maxGrade}. Shorten sentences.`,
    });
  } else {
    passes.push(`reading-grade ${grade}`);
  }

  const slop = findSlop(markdown);
  if (slop.length > 0) {
    failures.push({ check: "slop", detail: `Remove: ${slop.join(", ")}` });
  } else {
    passes.push("no-slop");
  }

  if (!/^#\s+\S/m.test(markdown)) {
    failures.push({ check: "seo", detail: "Missing H1." });
  } else {
    passes.push("h1");
  }
  if (!/^##\s+\S/m.test(markdown)) {
    failures.push({ check: "seo", detail: "Need at least one H2." });
  } else {
    passes.push("h2");
  }

  const invented = inventedClaims(markdown, options.config);
  if (invented.length > 0) {
    failures.push({
      check: "claims",
      detail: `Claims not in exactFacts: ${invented.join("; ")}`,
    });
  } else {
    passes.push("claims");
  }

  if (!hasMarkdownImage(markdown)) {
    failures.push({ check: "image", detail: "Add one real screenshot with alt text." });
  } else {
    passes.push("image");
  }

  if (!hasCta(markdown)) {
    failures.push({ check: "cta", detail: "Add a clear CTA (talk to us / get started / open a PR)." });
  } else {
    passes.push("cta");
  }

  if (!pageMentionsBrand(markdown, options.config.brand)) {
    failures.push({ check: "brand", detail: "Name the brand or canonical host in the article." });
  } else {
    passes.push("brand");
  }

  if (words < 300) {
    failures.push({ check: "length", detail: `Only ${words} words; write a full article, not a stub.` });
  } else {
    passes.push(`length ${words}`);
  }

  return {
    file: options.file,
    passed: failures.length === 0,
    readingGrade: grade,
    wordCount: words,
    failures,
    passes,
  };
}

function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/!\[[^\]]*]\([^)]+\)/g, " ")
    .replace(/\[[^\]]*]\([^)]+\)/g, " ")
    .replace(/[#>*_`-]/g, " ");
}

function inventedClaims(markdown: string, config: SiteConfig): string[] {
  const allowed = [
    ...config.brand.exactFacts.pricing,
    ...config.brand.exactFacts.features,
    ...config.brand.exactFacts.locations,
    config.brand.name,
    ...config.brand.founders.map((item) => item.name),
  ]
    .join(" ")
    .toLowerCase();
  const money = markdown.match(/\$\s?\d[\d,]*(?:\.\d+)?/g) ?? [];
  const hits: string[] = [];
  for (const amount of money) {
    if (!allowed.includes(amount.replace(/\s+/g, "").toLowerCase()) && !allowed.includes(amount.toLowerCase())) {
      hits.push(amount);
    }
  }
  return [...new Set(hits)];
}
