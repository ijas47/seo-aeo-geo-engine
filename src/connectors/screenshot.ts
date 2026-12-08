import { createHash } from "node:crypto";
import { fetchRaw } from "../lib/crawler.js";
import { env, loadDotEnv } from "../lib/env.js";
import { writeBinaryFile, writeTextFile } from "../lib/store.js";

export interface ScreenshotResult {
  url: string;
  path: string;
  provider: "screenshotone" | "urlbox" | "html-snapshot";
  contentType: string;
  bytes: number;
  warning?: string;
}

export async function captureScreenshot(
  url: string,
  outDir = "data/screenshots",
): Promise<ScreenshotResult> {
  await loadDotEnv();
  const slug = createHash("sha1").update(url).digest("hex").slice(0, 12);

  const screenshotOne = env("SCREENSHOTONE_ACCESS_KEY") ?? env("SCREENSHOT_API_KEY");
  if (screenshotOne && (env("SCREENSHOT_PROVIDER") ?? "screenshotone") !== "urlbox") {
    const endpoint = new URL("https://api.screenshotone.com/take");
    endpoint.searchParams.set("access_key", screenshotOne);
    endpoint.searchParams.set("url", url);
    endpoint.searchParams.set("format", "png");
    endpoint.searchParams.set("block_cookie_banners", "true");
    return fetchBinary(url, endpoint.toString(), `${outDir}/${slug}.png`, "screenshotone");
  }

  const urlbox = env("URLBOX_API_KEY");
  if (urlbox) {
    const secret = env("URLBOX_API_SECRET") ?? "";
    const endpoint = `https://api.urlbox.io/v1/${urlbox}/png?url=${encodeURIComponent(url)}${secret ? `&secret=${encodeURIComponent(secret)}` : ""}`;
    return fetchBinary(url, endpoint, `${outDir}/${slug}.png`, "urlbox");
  }

  const fetched = await fetchRaw(url);
  const snapshot = [
    `# Snapshot of ${url}`,
    `status: ${fetched.status}`,
    `final: ${fetched.finalUrl}`,
    "",
    fetched.body.slice(0, 8000),
  ].join("\n");
  const path = await writeTextFile(`${outDir}/${slug}.html.txt`, snapshot);
  const result: ScreenshotResult = {
    url,
    path,
    provider: "html-snapshot",
    contentType: "text/plain",
    bytes: snapshot.length,
    warning:
      "No SCREENSHOTONE_ACCESS_KEY or URLBOX_API_KEY. Saved a raw-HTML snapshot instead of a PNG.",
  };
  return result;
}

async function fetchBinary(
  url: string,
  endpoint: string,
  path: string,
  provider: "screenshotone" | "urlbox",
): Promise<ScreenshotResult> {
  const response = await fetch(endpoint);
  if (!response.ok) {
    throw new Error(`${provider} HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const written = await writeBinaryFile(path, buffer);
  return {
    url,
    path: written,
    provider,
    contentType: response.headers.get("content-type") ?? "image/png",
    bytes: buffer.length,
  };
}
