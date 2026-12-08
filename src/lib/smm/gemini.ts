import type { z } from "zod";

export interface AiProviderStatus {
  provider: "gemini" | "deterministic_fallback";
  model: string;
  configured: boolean;
}

export interface GeminiJsonSuccess<T> {
  ok: true;
  data: T;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface GeminiJsonFailure {
  ok: false;
  reason: string;
}

export type GeminiJsonResponse<T> = GeminiJsonSuccess<T> | GeminiJsonFailure;

export interface CallGeminiJsonParams<T> {
  systemInstruction: string;
  userPrompt: string;
  schema?: z.ZodType<T>;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";
const DEFAULT_GEMINI_BASE_URL =
  "https://generativelanguage.googleapis.com/v1beta";
const FALLBACK_MODEL_NAME = "smm-studio-fallback-v1";
const DEFAULT_TIMEOUT_MS = 15_000;

function getGeminiConfig() {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || "";
  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const rawBaseUrl = (
    process.env.GEMINI_API_BASE_URL?.trim() || DEFAULT_GEMINI_BASE_URL
  ).replace(/\/+$/, "");

  let baseUrl = DEFAULT_GEMINI_BASE_URL;
  try {
    const parsed = new URL(rawBaseUrl);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      baseUrl = rawBaseUrl;
    }
  } catch {
    baseUrl = DEFAULT_GEMINI_BASE_URL;
  }

  return { apiKey, model, baseUrl };
}

/**
 * Returns non-sensitive AI provider status for UI & telemetry (never exposes API keys).
 */
export function getAiProviderStatus(): AiProviderStatus {
  const { apiKey, model } = getGeminiConfig();
  const configured = apiKey.length > 0 && !apiKey.includes("CHANGE_ME");
  return {
    provider: configured ? "gemini" : "deterministic_fallback",
    model: configured ? model : FALLBACK_MODEL_NAME,
    configured,
  };
}

/**
 * Calls Google Gemini REST API (`:generateContent`) with strict JSON output mode
 * and `x-goog-api-key` header (never URL query params so keys cannot leak into logs).
 * Always call OUTSIDE open Prisma RLS transactions so network latency never holds DB connections.
 */
export async function callGeminiJson<T>(
  params: CallGeminiJsonParams<T>
): Promise<GeminiJsonResponse<T>> {
  const { apiKey, model, baseUrl } = getGeminiConfig();
  if (!apiKey || apiKey.includes("CHANGE_ME")) {
    return { ok: false, reason: "GEMINI_API_KEY not configured" };
  }

  const endpoint = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
  const timeoutMs =
    typeof params.timeoutMs === "number" &&
    Number.isFinite(params.timeoutMs) &&
    params.timeoutMs > 0
      ? Math.min(params.timeoutMs, 30_000)
      : DEFAULT_TIMEOUT_MS;

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: params.systemInstruction }],
        },
        contents: [
          {
            role: "user",
            parts: [{ text: params.userPrompt }],
          },
        ],
        generationConfig: {
          temperature: params.temperature ?? 0.3,
          maxOutputTokens: params.maxOutputTokens ?? 1536,
          responseMimeType: "application/json",
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      return { ok: false, reason: `Gemini HTTP ${res.status}` };
    }

    const payload = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
    };

    const rawText = payload.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!rawText) {
      return { ok: false, reason: "Empty Gemini candidate response" };
    }

    const cleaned = rawText
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

    let parsed: unknown;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      return { ok: false, reason: "Malformed JSON returned by Gemini" };
    }

    let validatedData: T;
    if (params.schema) {
      const checked = params.schema.safeParse(parsed);
      if (!checked.success) {
        return {
          ok: false,
          reason: "Gemini JSON response did not match expected schema",
        };
      }
      validatedData = checked.data;
    } else {
      validatedData = parsed as T;
    }

    const promptTokens = payload.usageMetadata?.promptTokenCount ?? 0;
    const completionTokens = payload.usageMetadata?.candidatesTokenCount ?? 0;
    const totalTokens =
      payload.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens;

    return {
      ok: true,
      data: validatedData,
      model,
      promptTokens,
      completionTokens,
      totalTokens: Math.max(totalTokens, 1),
    };
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      return { ok: false, reason: "Gemini request timed out" };
    }
    return {
      ok: false,
      reason: "Gemini request failed",
    };
  }
}
