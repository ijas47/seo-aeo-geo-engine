import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { google } from "googleapis";
import { env } from "./env.js";

export type GoogleAuthClient =
  | InstanceType<(typeof google.auth)["GoogleAuth"]>
  | InstanceType<(typeof google.auth)["OAuth2"]>;

export async function createGoogleAuth(
  scopes: string[],
): Promise<GoogleAuthClient | undefined> {
  const oauth = oauthFromEnv(scopes);
  if (oauth) {
    return oauth;
  }

  const json = env("GSC_SERVICE_ACCOUNT_JSON") ?? env("GOOGLE_SERVICE_ACCOUNT_JSON");
  const keyFile =
    env("GOOGLE_APPLICATION_CREDENTIALS") ??
    env("GSC_SERVICE_ACCOUNT_FILE") ??
    env("GOOGLE_SERVICE_ACCOUNT_FILE");

  if (json) {
    const credentials = await parseServiceAccount(json);
    return new google.auth.GoogleAuth({ credentials, scopes });
  }
  if (keyFile && existsSync(keyFile)) {
    return new google.auth.GoogleAuth({ keyFile, scopes });
  }
  return undefined;
}

function oauthFromEnv(scopes: string[]): InstanceType<(typeof google.auth)["OAuth2"]> | undefined {
  const clientId = env("GSC_OAUTH_CLIENT_ID") ?? env("GOOGLE_OAUTH_CLIENT_ID");
  const clientSecret = env("GSC_OAUTH_CLIENT_SECRET") ?? env("GOOGLE_OAUTH_CLIENT_SECRET");
  const refreshToken = env("GSC_OAUTH_REFRESH_TOKEN") ?? env("GOOGLE_OAUTH_REFRESH_TOKEN");
  if (!clientId || !clientSecret || !refreshToken) {
    return undefined;
  }
  const client = new google.auth.OAuth2(clientId, clientSecret);
  client.setCredentials({ refresh_token: refreshToken, scope: scopes.join(" ") });
  return client;
}

async function parseServiceAccount(raw: string): Promise<Record<string, unknown>> {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed) as Record<string, unknown>;
  }
  const file = await readFile(trimmed, "utf8");
  return JSON.parse(file) as Record<string, unknown>;
}
