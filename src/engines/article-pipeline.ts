import type { SiteConfig } from "../schemas/entity-graph.js";
import { runBlogWriter, type WrittenArticle } from "./blog-writer.js";
import { runContentQa, type QaReport } from "./content-qa.js";
import { runPublisher, type PublishReport } from "./publisher.js";

export interface ArticlePipelineReport {
  keyword: string;
  attempts: number;
  article: WrittenArticle;
  qa: QaReport;
  publish?: PublishReport;
}

export async function runArticlePipeline(options: {
  config: SiteConfig;
  keyword?: string;
  file?: string;
  ticket?: boolean;
  screenshotUrl?: string;
  maxAttempts?: number;
  dryRun?: boolean;
}): Promise<ArticlePipelineReport> {
  const maxAttempts = options.maxAttempts ?? 3;
  let article = await runBlogWriter({
    config: options.config,
    ...(options.dryRun === true ? { dryRun: true } : {}),
    ...(options.keyword !== undefined ? { keyword: options.keyword } : {}),
    ...(options.file !== undefined ? { file: options.file } : {}),
    ...(options.ticket === true ? { ticket: true } : {}),
    ...(options.screenshotUrl !== undefined ? { screenshotUrl: options.screenshotUrl } : {}),
  });
  let qa = await runContentQa({ config: options.config, file: article.path, markdown: article.markdown });
  let attempts = 1;
  while (!qa.passed && attempts < maxAttempts) {
    article = await runBlogWriter({
      config: options.config,
      file: article.path,
      keyword: article.keyword,
      rewriteFromQa: qa,
      ...(options.dryRun === true ? { dryRun: true } : {}),
      ...(article.linearId !== undefined ? { ticket: false } : {}),
    });
    qa = await runContentQa({ config: options.config, file: article.path, markdown: article.markdown });
    attempts += 1;
  }
  article.qa = qa;
  const report: ArticlePipelineReport = {
    keyword: article.keyword,
    attempts,
    article,
    qa,
  };
  if (qa.passed) {
    report.publish = await runPublisher({
      config: options.config,
      file: article.path,
      markdown: article.markdown,
      ...(options.dryRun === true ? { dryRun: true } : {}),
      ...(article.linearId !== undefined ? { linearId: article.linearId } : {}),
    });
  }
  return report;
}
