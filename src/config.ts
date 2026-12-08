import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { SiteConfigSchema, type SiteConfig } from "./schemas/entity-graph.js";

export const DEFAULT_CONFIG_PATH = "config/site.config.json";
export const EXAMPLE_CONFIG_PATH = "config/site.config.example.json";

export async function loadSiteConfig(
  configPath = DEFAULT_CONFIG_PATH,
): Promise<SiteConfig> {
  const absolute = resolve(configPath);
  let raw: string;
  try {
    raw = await readFile(absolute, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new Error(
        `Site config not found at ${absolute}. Copy ${EXAMPLE_CONFIG_PATH} to ${DEFAULT_CONFIG_PATH} and fill in your brand facts.`,
      );
    }
    throw error;
  }

  return SiteConfigSchema.parse(JSON.parse(raw) as unknown);
}
