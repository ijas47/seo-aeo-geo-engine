import { loadGscReport, type GscReport } from "../connectors/gsc.js";
import { createLinearIssue } from "../connectors/linear.js";
import { captureScreenshot } from "../connectors/screenshot.js";
import { runTechnicalAudit } from "./technical-audit.js";
import { runConversionFocus } from "./conversion-focus.js";
import type { SiteConfig } from "../schemas/entity-graph.js";

export interface ImproveTicket {
  page: string;
  query: string;
  reason: string;
  kind: "decay" | "striking-distance" | "technical" | "conversion";
  screenshot?: string;
  linear?: { identifier?: string; url?: string; reason?: string };
}

export interface PerformanceAuditReport {
  generatedAt: string;
  weekly: true;
  tickets: ImproveTicket[];
  warnings: string[];
}

export async function runPerformanceAudit(options: {
  config: SiteConfig;
  gscCsv?: string;
  conversionCsv?: string;
  screenshot?: boolean;
  dryRun?: boolean;
  skipLinear?: boolean;
  limit?: number;
}): Promise<PerformanceAuditReport> {
  const warnings: string[] = [];
  const limit = options.limit ?? 8;
  const tickets: ImproveTicket[] = [];

  let gsc: GscReport | undefined;
  try {
    gsc = await loadGscReport({
      ...(options.gscCsv !== undefined ? { csv: options.gscCsv } : {}),
    });
  } catch (error) {
    warnings.push(`GSC skipped: ${error instanceof Error ? error.message : String(error)}`);
  }

  for (const decay of gsc?.decayCandidates.slice(0, 5) ?? []) {
    tickets.push({
      page: decay.page,
      query: queryFor(gsc, decay.page) ?? decay.page,
      reason: decay.reason,
      kind: "decay",
    });
  }
  for (const hit of gsc?.strikingDistance.slice(0, 5) ?? []) {
    if (hit.page && !tickets.some((item) => item.page === hit.page)) {
      tickets.push({
        page: hit.page,
        query: hit.query,
        reason: hit.reason,
        kind: "striking-distance",
      });
    }
  }

  try {
    const focus = await runConversionFocus({
      config: options.config,
      ...(options.conversionCsv !== undefined ? { csv: options.conversionCsv } : {}),
    });
    for (const row of focus.conversions.topPaths.slice(0, 3)) {
      tickets.push({
        page: row.path,
        query: `Improve converting page ${row.path}`,
        reason: `${row.conversions} conversions / ${row.visitors} visitors`,
        kind: "conversion",
      });
    }
  } catch (error) {
    warnings.push(`Conversions skipped: ${error instanceof Error ? error.message : String(error)}`);
  }

  const homepage = options.config.brand.canonicalUrl;
  try {
    const audit = await runTechnicalAudit(homepage, { maxPages: 5 });
    const critical = audit.pages.flatMap((page) =>
      page.signals.filter((signal) => signal.severity === "critical").map((signal) => ({
        page: page.finalUrl,
        query: signal.id,
        reason: `${signal.id}: ${signal.evidence}`,
        kind: "technical" as const,
      })),
    );
    tickets.push(...critical.slice(0, 3));
  } catch (error) {
    warnings.push(`Technical audit skipped: ${error instanceof Error ? error.message : String(error)}`);
  }

  const unique = dedupe(tickets).slice(0, limit);
  if (options.screenshot) {
    for (const ticket of unique) {
      if (!/^https?:/i.test(ticket.page)) {
        continue;
      }
      try {
        ticket.screenshot = (await captureScreenshot(ticket.page)).path;
      } catch (error) {
        warnings.push(`Screenshot skipped for ${ticket.page}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  if (!options.dryRun && options.skipLinear !== true) {
    for (const ticket of unique) {
      const created = await createLinearIssue({
        lane: "seo-improve",
        title: `${ticket.kind}: ${ticket.page}`,
        description: [
          `Page: ${ticket.page}`,
          `Query: ${ticket.query}`,
          `Reason: ${ticket.reason}`,
          ticket.screenshot ? `Screenshot: ${ticket.screenshot}` : "",
          "",
          "Run `geo-engine fanout --prompt \"<query>\" --target <page>` and patch the existing URL.",
          "QA the fix, then `geo-engine publish` and mark this ticket Done.",
        ].join("\n"),
      });
      ticket.linear = {
        ...(created.identifier !== undefined ? { identifier: created.identifier } : {}),
        ...(created.url !== undefined ? { url: created.url } : {}),
        ...(created.reason !== undefined ? { reason: created.reason } : {}),
      };
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    weekly: true,
    tickets: unique,
    warnings,
  };
}

function queryFor(gsc: GscReport | undefined, page: string): string | undefined {
  return gsc?.strikingDistance.find((item) => item.page === page)?.query;
}

function dedupe(tickets: ImproveTicket[]): ImproveTicket[] {
  const seen = new Set<string>();
  const out: ImproveTicket[] = [];
  for (const ticket of tickets) {
    const key = ticket.page.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(ticket);
  }
  return out;
}
