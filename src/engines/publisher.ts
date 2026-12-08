import { copyFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { completeLinearIssue } from "../connectors/linear.js";
import { env, loadDotEnv } from "../lib/env.js";
import { writeTextFile } from "../lib/store.js";
import type { SiteConfig } from "../schemas/entity-graph.js";
import { runContentQa, type QaReport } from "./content-qa.js";

export interface PublishReport {
  file: string;
  publishedPath?: string;
  passedQa: boolean;
  autoPublish: boolean;
  webhook?: { ok: boolean; status?: number; detail: string };
  linear?: { identifier?: string; state?: string; reason?: string };
  qa: QaReport;
}

export async function runPublisher(options: {
  config: SiteConfig;
  file: string;
  markdown?: string;
  linearId?: string;
  outDir?: string;
  dryRun?: boolean;
  force?: boolean;
}): Promise<PublishReport> {
  await loadDotEnv();
  const qa = await runContentQa({
    config: options.config,
    file: options.file,
    ...(options.markdown !== undefined ? { markdown: options.markdown } : {}),
  });
  if (!qa.passed && options.force !== true && options.config.guardrails.requireQaBeforePublish) {
    return {
      file: options.file,
      passedQa: false,
      autoPublish: false,
      qa,
    };
  }

  const autoPublish = options.config.guardrails.autoPublish || options.force === true;
  const report: PublishReport = {
    file: options.file,
    passedQa: qa.passed,
    autoPublish,
    qa,
  };

  if (options.dryRun || !autoPublish) {
    report.webhook = {
      ok: true,
      detail: autoPublish
        ? "dry-run: would publish after QA pass"
        : "autoPublish is false. Draft is QA-ready; merge the PR or set guardrails.autoPublish true.",
    };
    return report;
  }

  const publishedPath = join(options.outDir ?? "content/published", basename(options.file));
  await copyFile(options.file, publishedPath).catch(async () => {
    const { readFile } = await import("node:fs/promises");
    await writeTextFile(publishedPath, await readFile(options.file, "utf8"));
  });
  report.publishedPath = publishedPath;

  const webhookUrl = env("PUBLISH_WEBHOOK_URL");
  if (webhookUrl) {
    report.webhook = await postWebhook(webhookUrl, options.file, publishedPath);
  } else {
    report.webhook = {
      ok: true,
      detail: "Copied to content/published. Set PUBLISH_WEBHOOK_URL to push to your CMS.",
    };
  }

  if (options.linearId) {
    const done = await completeLinearIssue(options.linearId);
    report.linear = {
      ...(done.identifier !== undefined ? { identifier: done.identifier } : {}),
      ...(done.state !== undefined ? { state: done.state } : {}),
      ...(done.reason !== undefined ? { reason: done.reason } : {}),
    };
  }
  return report;
}

async function postWebhook(
  url: string,
  file: string,
  publishedPath: string,
): Promise<{ ok: boolean; status?: number; detail: string }> {
  const { readFile } = await import("node:fs/promises");
  const markdown = await readFile(file, "utf8");
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ file, publishedPath, markdown }),
  });
  return {
    ok: response.ok,
    status: response.status,
    detail: response.ok ? "CMS webhook accepted the article." : (await response.text()).slice(0, 300),
  };
}
