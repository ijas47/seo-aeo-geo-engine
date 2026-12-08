import { env, loadDotEnv } from "./env.js";

export type LlmProvider = "openai" | "openrouter" | "gemini" | "perplexity";

export interface LlmCompletion {
  provider: LlmProvider;
  model: string;
  text: string;
  citations: string[];
}

export interface LlmRequest {
  provider: LlmProvider;
  prompt: string;
  system?: string;
  model?: string;
}

const DEFAULT_SYSTEM =
  "Answer the buyer's question directly. Name specific products. When you rely on a third-party page (roundup, directory, Reddit thread, review, or vendor site), include the exact URL as a markdown link. Do not invent URLs. If you are unsure, say you are unsure.";

export function configuredProviders(): LlmProvider[] {
  const providers: LlmProvider[] = [];
  if (env("OPENAI_API_KEY")) {
    providers.push("openai");
  }
  if (env("OPENROUTER_API_KEY")) {
    providers.push("openrouter");
  }
  if (env("GEMINI_API_KEY") || env("GOOGLE_GENERATIVE_AI_API_KEY") || env("GOOGLE_API_KEY")) {
    providers.push("gemini");
  }
  if (env("PERPLEXITY_API_KEY")) {
    providers.push("perplexity");
  }
  return providers;
}

export function firstConfiguredProvider(): LlmProvider | undefined {
  return configuredProviders()[0];
}

export async function completePrompt(request: LlmRequest): Promise<LlmCompletion> {
  await loadDotEnv();
  if (request.provider === "gemini") {
    return completeGemini(request);
  }
  if (request.provider === "perplexity") {
    return completePerplexity(request);
  }
  return completeOpenAiCompatible(request);
}

async function completeOpenAiCompatible(request: LlmRequest): Promise<LlmCompletion> {
  const usingOpenRouter = request.provider === "openrouter";
  const apiKey = usingOpenRouter ? env("OPENROUTER_API_KEY") : env("OPENAI_API_KEY");
  if (!apiKey) {
    throw new Error(
      usingOpenRouter
        ? "OPENROUTER_API_KEY is not set."
        : "OPENAI_API_KEY is not set.",
    );
  }
  const baseUrl = (
    usingOpenRouter
      ? env("OPENROUTER_BASE_URL") ?? "https://openrouter.ai/api/v1"
      : env("OPENAI_BASE_URL") ?? "https://api.openai.com/v1"
  ).replace(/\/$/, "");
  const model =
    request.model ??
    (usingOpenRouter ? env("OPENROUTER_MODEL") ?? "openai/gpt-4o-mini" : env("OPENAI_MODEL") ?? "gpt-4o-mini");

  const headers: Record<string, string> = {
    authorization: `Bearer ${apiKey}`,
    "content-type": "application/json",
  };
  if (usingOpenRouter) {
    headers["http-referer"] = "https://github.com/ijas47/seo-aeo-geo-engine";
    headers["x-title"] = "SEO AEO GEO Engine";
  }

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: [
        { role: "system", content: request.system ?? DEFAULT_SYSTEM },
        { role: "user", content: request.prompt },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(`${request.provider} HTTP ${response.status}: ${(await response.text()).slice(0, 400)}`);
  }
  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>;
    citations?: string[];
  };
  const content = json.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw new Error(`${request.provider} response did not include message content.`);
  }
  return {
    provider: request.provider,
    model,
    text: content,
    citations: Array.isArray(json.citations) ? json.citations.filter((item) => typeof item === "string") : [],
  };
}

async function completePerplexity(request: LlmRequest): Promise<LlmCompletion> {
  const apiKey = env("PERPLEXITY_API_KEY");
  if (!apiKey) {
    throw new Error("PERPLEXITY_API_KEY is not set.");
  }
  const model = request.model ?? env("PERPLEXITY_MODEL") ?? "sonar";
  const response = await fetch("https://api.perplexity.ai/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: [
        { role: "system", content: request.system ?? DEFAULT_SYSTEM },
        { role: "user", content: request.prompt },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(`perplexity HTTP ${response.status}: ${(await response.text()).slice(0, 400)}`);
  }
  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>;
    citations?: unknown;
  };
  const content = json.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw new Error("perplexity response did not include message content.");
  }
  const citations = Array.isArray(json.citations)
    ? json.citations.filter((item): item is string => typeof item === "string")
    : [];
  return { provider: "perplexity", model, text: content, citations };
}

async function completeGemini(request: LlmRequest): Promise<LlmCompletion> {
  const apiKey = env("GEMINI_API_KEY") ?? env("GOOGLE_GENERATIVE_AI_API_KEY") ?? env("GOOGLE_API_KEY");
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not set.");
  }
  const model = request.model ?? env("GEMINI_MODEL") ?? "gemini-2.0-flash";
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    systemInstruction: { parts: [{ text: request.system ?? DEFAULT_SYSTEM }] },
    contents: [{ role: "user", parts: [{ text: request.prompt }] }],
    tools: [{ google_search: {} }],
  };
  let response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status === 400) {
    const { tools: _ignored, ...rest } = body;
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(rest),
    });
  }
  if (!response.ok) {
    throw new Error(`gemini HTTP ${response.status}: ${(await response.text()).slice(0, 400)}`);
  }
  const json = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      groundingMetadata?: { groundingChunks?: Array<{ web?: { uri?: string } }> };
    }>;
  };
  const candidate = json.candidates?.[0];
  const text = candidate?.content?.parts?.map((part) => part.text ?? "").join("\n").trim() ?? "";
  if (text.length === 0) {
    throw new Error("gemini response did not include text.");
  }
  const citations =
    candidate?.groundingMetadata?.groundingChunks
      ?.map((chunk) => chunk.web?.uri)
      .filter((uri): uri is string => typeof uri === "string" && uri.length > 0) ?? [];
  return { provider: "gemini", model, text, citations };
}
