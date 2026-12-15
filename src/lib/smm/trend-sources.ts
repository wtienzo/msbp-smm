import crypto from "node:crypto";
import { withTenantRls } from "@/lib/prisma";
import { safeJsonParse } from "./api-helpers";
import { publishSmmEvent } from "./event-bus";
import {
  calculateVelocityScore,
  ensureTrackedHashtagInTx,
  extractHashtagsFromText,
  normalizeHashtag,
  recordHashtagSnapshotInTx,
  upsertHashtagCoOccurrenceDeltasInTx,
} from "./hashtag-graph";
import { refreshInstagramHashtagSignals } from "./social/ig-hashtag-radar";

const FETCH_TIMEOUT_MS = 8_000;
const GOOGLE_RSS_TTL_MINUTES = 120; // 2h TTL
const REDDIT_TTL_MINUTES = 120; // 2h TTL
const DEFAULT_YOUTUBE_TTL_MINUTES = 360; // 6h TTL (SMM_TREND_CACHE_MINUTES)
const MAX_CATEGORIES_PER_REFRESH = 6;
const MAX_WATCHED_TAGS_YOUTUBE_SEARCH = 3;
const SUBREDDIT_PATTERN = /^[a-zA-Z0-9_]{2,32}$/;

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "your",
  "about",
  "over",
  "after",
  "before",
  "what",
  "when",
  "where",
  "which",
  "while",
  "will",
  "their",
  "there",
  "have",
  "been",
  "more",
  "than",
  "most",
  "news",
  "daily",
  "today",
  "video",
  "watch",
]);

export type TrendSourceName =
  | "google_trends"
  | "google_news"
  | "youtube"
  | "reddit"
  | "instagram_api"
  | "manual";

export interface ParsedTrendItem {
  source: Exclude<TrendSourceName, "manual">;
  scope: "general" | "category" | "hashtag";
  categoryId?: string | null;
  externalId: string;
  title: string;
  summary: string;
  sourceUrl: string;
  regionCode: string;
  velocityScore: number;
  relevanceScore: number;
  tags: string[];
  rawMetadata: Record<string, unknown>;
  publishedAt: Date;
}

export interface TrendRefreshSummary {
  tenantId: string;
  refreshedAt: string;
  forced: boolean;
  sourcesAttempted: string[];
  sourcesSkippedFresh: string[];
  signalsCreated: number;
  signalsUpdated: number;
  hashtagsUpdated: number;
  coOccurrencesUpdated: number;
  warnings: string[];
}

export interface RefreshWorkspaceTrendsOptions {
  force?: boolean;
  categoryId?: string;
  fetchImpl?: typeof fetch;
  correlationId?: string;
}

function getYouTubeCacheTtlMinutes(): number {
  const raw = Number.parseInt(process.env.SMM_TREND_CACHE_MINUTES ?? "", 10);
  if (Number.isFinite(raw) && raw >= 5 && raw <= 1440) {
    return raw;
  }
  return DEFAULT_YOUTUBE_TTL_MINUTES;
}

function hashExternalKey(prefix: string, seed: string): string {
  const digest = crypto.createHash("sha256").update(seed).digest("hex").slice(0, 20);
  return `${prefix}-${digest}`;
}

function safeCodePoint(code: number): string {
  if (
    !Number.isInteger(code) ||
    code < 0 ||
    code > 0x10ffff ||
    (code >= 0xd800 && code <= 0xdfff)
  ) {
    return "";
  }
  return String.fromCodePoint(code);
}

/**
 * Unwraps CDATA and performs single-pass XML entity decoding with bounded Unicode
 * code point validation and `&amp;` decoded last to prevent double-unescaping.
 */
export function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      safeCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      safeCodePoint(Number.parseInt(dec, 10))
    )
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function stripHtmlTags(input: string): string {
  return input
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractXmlTag(block: string, tagName: string): string {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
  const match = block.match(regex);
  if (!match) return "";
  return decodeXmlEntities(match[1]).trim();
}

function sanitizeHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return "";
  } catch {
    return "";
  }
}

function parseApproxTraffic(raw: string): number {
  const digits = raw.replace(/[^0-9]/g, "");
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1000;
}

function parseDateSafe(raw: string): Date {
  if (!raw) return new Date();
  const ts = Date.parse(raw);
  return Number.isNaN(ts) ? new Date() : new Date(ts);
}

function deriveCandidateTags(
  textSources: string[],
  keywords: string[] = []
): string[] {
  const tags = new Set<string>();

  for (const text of textSources) {
    for (const tag of extractHashtagsFromText(text)) {
      tags.add(tag);
    }
  }

  for (const kw of keywords) {
    const normalized = normalizeHashtag(kw);
    if (normalized) {
      tags.add(normalized);
    }
  }

  // If few explicit hashtags were present, add normalized multi-word phrase or salient words
  if (tags.size < 3 && textSources[0]) {
    const cleanedTitle = stripHtmlTags(textSources[0]).replace(/\s+-\s+[^-]+$/, "");
    const phraseTag = normalizeHashtag(cleanedTitle);
    if (phraseTag && phraseTag.length <= 28) {
      tags.add(phraseTag);
    }

    const words = cleanedTitle
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
    for (const word of words) {
      const normalized = normalizeHashtag(word);
      if (normalized) {
        tags.add(normalized);
        if (tags.size >= 5) break;
      }
    }
  }

  return Array.from(tags).slice(0, 8);
}

/**
 * Parses Google Trends Daily RSS XML into normalized trend items with candidate tags.
 */
export function parseGoogleTrendsRss(
  xml: string,
  regionCode = "US"
): ParsedTrendItem[] {
  if (!xml || typeof xml !== "string") return [];
  const items: ParsedTrendItem[] = [];
  const itemMatches = xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi);

  for (const match of itemMatches) {
    const block = match[1];
    const title = stripHtmlTags(extractXmlTag(block, "title"));
    if (!title) continue;

    const itemLink = sanitizeHttpUrl(extractXmlTag(block, "link"));
    const newsUrl = sanitizeHttpUrl(extractXmlTag(block, "ht:news_item_url"));
    const sourceUrl = newsUrl || itemLink;
    const description = stripHtmlTags(extractXmlTag(block, "description"));
    const newsTitle = stripHtmlTags(extractXmlTag(block, "ht:news_item_title"));
    const newsSnippet = stripHtmlTags(extractXmlTag(block, "ht:news_item_snippet"));
    const approxTrafficRaw = extractXmlTag(block, "ht:approx_traffic");
    const pubDate = parseDateSafe(extractXmlTag(block, "pubDate"));

    const traffic = parseApproxTraffic(approxTrafficRaw);
    const recencyHours = Math.max(
      0,
      (Date.now() - pubDate.getTime()) / (1000 * 60 * 60)
    );
    const velocityScore = calculateVelocityScore({
      mentionCount: Math.round(traffic / 500),
      sourceWeight: 1.3,
      recencyHours,
    });

    const summary =
      [newsTitle, newsSnippet || description].filter(Boolean).join(" — ").slice(0, 600) ||
      `Rising daily Google Trends topic (${approxTrafficRaw || "active search volume"}).`;

    const tags = deriveCandidateTags([title, description, newsTitle, newsSnippet]);

    items.push({
      source: "google_trends",
      scope: "general",
      categoryId: null,
      externalId: hashExternalKey("gtrends", `${regionCode}:${title.toLowerCase()}`),
      title: title.slice(0, 240),
      summary,
      sourceUrl,
      regionCode,
      velocityScore,
      relevanceScore: Math.min(100, Math.round((velocityScore * 0.8 + 15) * 10) / 10),
      tags,
      rawMetadata: {
        approxTraffic: approxTrafficRaw || null,
        rssLink: itemLink || null,
        publishedAt: pubDate.toISOString(),
      },
      publishedAt: pubDate,
    });
  }

  return items;
}

/**
 * Parses Google News search RSS XML into normalized category trend items with candidate tags.
 */
export function parseGoogleNewsRss(
  xml: string,
  categoryKeywords: string[] = [],
  categoryId?: string | null,
  regionCode = "US"
): ParsedTrendItem[] {
  if (!xml || typeof xml !== "string") return [];
  const items: ParsedTrendItem[] = [];
  const itemMatches = xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi);

  for (const match of itemMatches) {
    const block = match[1];
    const rawTitle = stripHtmlTags(extractXmlTag(block, "title"));
    if (!rawTitle) continue;

    const publisher = stripHtmlTags(extractXmlTag(block, "source"));
    const title = rawTitle.slice(0, 240);
    const sourceUrl = sanitizeHttpUrl(extractXmlTag(block, "link"));
    const guid = extractXmlTag(block, "guid");
    const description = stripHtmlTags(extractXmlTag(block, "description")).slice(0, 600);
    const pubDate = parseDateSafe(extractXmlTag(block, "pubDate"));

    const recencyHours = Math.max(
      0,
      (Date.now() - pubDate.getTime()) / (1000 * 60 * 60)
    );

    const lowerBody = `${rawTitle} ${description}`.toLowerCase();
    const matchedKeywords = categoryKeywords.filter(
      (kw) => kw.trim().length > 0 && lowerBody.includes(kw.trim().toLowerCase())
    );

    const velocityScore = calculateVelocityScore({
      mentionCount: 25 + matchedKeywords.length * 20,
      sourceWeight: 1.0,
      recencyHours,
    });

    const relevanceScore = Math.min(
      100,
      Math.round((55 + matchedKeywords.length * 14 + (recencyHours < 12 ? 12 : 4)) * 10) / 10
    );

    const tags = deriveCandidateTags([rawTitle, description], matchedKeywords);

    items.push({
      source: "google_news",
      scope: categoryId ? "category" : "general",
      categoryId: categoryId ?? null,
      externalId: hashExternalKey("gnews", guid || sourceUrl || rawTitle.toLowerCase()),
      title,
      summary: description || (publisher ? `Reported by ${publisher}.` : ""),
      sourceUrl,
      regionCode,
      velocityScore,
      relevanceScore,
      tags,
      rawMetadata: {
        publisher: publisher || null,
        matchedKeywords,
        publishedAt: pubDate.toISOString(),
      },
      publishedAt: pubDate,
    });
  }

  return items;
}

async function fetchGoogleTrendsFeed(options: {
  geo?: string;
  fetchImpl: typeof fetch;
}): Promise<{ items: ParsedTrendItem[]; warning?: string }> {
  const geo = options.geo ?? "US";
  const url = `https://trends.google.com/trending/rss?geo=${encodeURIComponent(geo)}`;
  try {
    const res = await options.fetchImpl(url, {
      method: "GET",
      headers: {
        Accept: "application/rss+xml, application/xml, text/xml",
        "User-Agent": "MSBP-SMM-TrendRadar/1.0",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!res.ok) {
      return {
        items: [],
        warning: `Google Trends RSS returned HTTP ${res.status}; preserved existing signals.`,
      };
    }

    const xml = await res.text();
    return { items: parseGoogleTrendsRss(xml, geo).slice(0, 12) };
  } catch {
    return {
      items: [],
      warning: "Google Trends RSS fetch failed or timed out; preserved existing signals.",
    };
  }
}

async function fetchGoogleNewsFeedForCategory(options: {
  categoryId: string;
  categoryName: string;
  keywords: string[];
  fetchImpl: typeof fetch;
}): Promise<{ items: ParsedTrendItem[]; warning?: string }> {
  const queryTerms =
    options.keywords.length > 0
      ? options.keywords.slice(0, 3).join(" OR ")
      : options.categoryName;
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(
    queryTerms
  )}&hl=en-US&gl=US&ceid=US:en`;

  try {
    const res = await options.fetchImpl(url, {
      method: "GET",
      headers: {
        Accept: "application/rss+xml, application/xml, text/xml",
        "User-Agent": "MSBP-SMM-TrendRadar/1.0",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!res.ok) {
      return {
        items: [],
        warning: `Google News RSS for "${options.categoryName}" returned HTTP ${res.status}.`,
      };
    }

    const xml = await res.text();
    const parsed = parseGoogleNewsRss(
      xml,
      options.keywords,
      options.categoryId,
      "US"
    );
    return { items: parsed.slice(0, 6) };
  } catch {
    return {
      items: [],
      warning: `Google News RSS fetch for "${options.categoryName}" failed or timed out.`,
    };
  }
}

interface YouTubeVideoItem {
  id?: string | { videoId?: string };
  snippet?: {
    title?: string;
    description?: string;
    publishedAt?: string;
    channelTitle?: string;
    tags?: string[];
  };
  statistics?: {
    viewCount?: string;
    likeCount?: string;
  };
}

function mapYouTubeVideoToTrend(
  video: YouTubeVideoItem,
  options: {
    scope: "general" | "category" | "hashtag";
    categoryId?: string | null;
    extraTags?: string[];
    regionCode?: string;
  }
): ParsedTrendItem | null {
  const videoId =
    typeof video.id === "string" ? video.id : video.id?.videoId ?? "";
  const title = video.snippet?.title?.trim() ?? "";
  if (!videoId || !title) return null;

  const description = (video.snippet?.description ?? "").trim();
  const publishedAt = parseDateSafe(video.snippet?.publishedAt ?? "");
  const viewCount = Number.parseInt(video.statistics?.viewCount ?? "0", 10) || 0;
  const recencyHours = Math.max(
    0,
    (Date.now() - publishedAt.getTime()) / (1000 * 60 * 60)
  );

  const velocityScore = calculateVelocityScore({
    mentionCount: Math.max(15, Math.round(viewCount / 1000)),
    sourceWeight: 1.4,
    recencyHours,
  });

  const tags = deriveCandidateTags(
    [title, description],
    [...(video.snippet?.tags ?? []).slice(0, 5), ...(options.extraTags ?? [])]
  );

  return {
    source: "youtube",
    scope: options.scope,
    categoryId: options.categoryId ?? null,
    externalId: `yt-${videoId}`,
    title: title.slice(0, 240),
    summary:
      description.replace(/\s+/g, " ").slice(0, 500) ||
      `Trending YouTube Short by ${video.snippet?.channelTitle ?? "creator"}.`,
    sourceUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
    regionCode: options.regionCode ?? "US",
    velocityScore,
    relevanceScore: Math.min(100, Math.round((velocityScore * 0.85 + 10) * 10) / 10),
    tags,
    rawMetadata: {
      channelTitle: video.snippet?.channelTitle ?? null,
      viewCount,
      publishedAt: publishedAt.toISOString(),
    },
    publishedAt,
  };
}

async function fetchYouTubeFeeds(options: {
  categories: Array<{
    id: string;
    name: string;
    keywords: string[];
    youtubeCategoryId: string | null;
  }>;
  watchedTags: string[];
  fetchImpl: typeof fetch;
}): Promise<{ items: ParsedTrendItem[]; warnings: string[] }> {
  const apiKey = process.env.YOUTUBE_API_KEY?.trim();
  if (!apiKey) {
    return {
      items: [],
      warnings: [
        "YOUTUBE_API_KEY is not configured; skipped YouTube Data API v3 trend ingestion.",
      ],
    };
  }

  const items: ParsedTrendItem[] = [];
  const warnings: string[] = [];

  // 1. Low-quota videos.list?chart=mostPopular (1 quota unit)
  try {
    const popularUrl = new URL("https://www.googleapis.com/youtube/v3/videos");
    popularUrl.searchParams.set("part", "snippet,statistics");
    popularUrl.searchParams.set("chart", "mostPopular");
    popularUrl.searchParams.set("regionCode", "US");
    popularUrl.searchParams.set("maxResults", "10");
    popularUrl.searchParams.set("key", apiKey);

    const res = await options.fetchImpl(popularUrl.toString(), {
      method: "GET",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (res.ok) {
      const data = (await res.json()) as { items?: YouTubeVideoItem[] };
      for (const video of data.items ?? []) {
        const mapped = mapYouTubeVideoToTrend(video, {
          scope: "general",
          categoryId: null,
        });
        if (mapped) items.push(mapped);
      }
    } else {
      warnings.push(
        `YouTube mostPopular API returned HTTP ${res.status}; skipped popular chart.`
      );
    }
  } catch {
    warnings.push("YouTube mostPopular API request failed or timed out.");
  }

  // 2. Cached search.list?videoDuration=short for top category keywords & watched hashtags
  const searchQueries: Array<{
    query: string;
    scope: "category" | "hashtag";
    categoryId: string | null;
    extraTags: string[];
  }> = [];

  for (const cat of options.categories.slice(0, 2)) {
    const term = cat.keywords[0] || cat.name;
    searchQueries.push({
      query: `${term} shorts`,
      scope: "category",
      categoryId: cat.id,
      extraTags: cat.keywords.slice(0, 2),
    });
  }

  for (const tag of options.watchedTags.slice(0, MAX_WATCHED_TAGS_YOUTUBE_SEARCH)) {
    searchQueries.push({
      query: `#${tag}`,
      scope: "hashtag",
      categoryId: null,
      extraTags: [tag],
    });
  }

  for (const sq of searchQueries) {
    try {
      const searchUrl = new URL("https://www.googleapis.com/youtube/v3/search");
      searchUrl.searchParams.set("part", "snippet");
      searchUrl.searchParams.set("type", "video");
      searchUrl.searchParams.set("videoDuration", "short");
      searchUrl.searchParams.set("order", "viewCount");
      searchUrl.searchParams.set("maxResults", "5");
      searchUrl.searchParams.set("q", sq.query);
      searchUrl.searchParams.set("key", apiKey);

      const res = await options.fetchImpl(searchUrl.toString(), {
        method: "GET",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });

      if (res.ok) {
        const data = (await res.json()) as { items?: YouTubeVideoItem[] };
        for (const video of data.items ?? []) {
          const mapped = mapYouTubeVideoToTrend(video, {
            scope: sq.scope,
            categoryId: sq.categoryId,
            extraTags: sq.extraTags,
          });
          if (mapped) items.push(mapped);
        }
      } else {
        warnings.push(
          `YouTube Shorts search API returned HTTP ${res.status} for query "${sq.query}".`
        );
      }
    } catch {
      warnings.push(
        `YouTube Shorts search API request failed or timed out for query "${sq.query}".`
      );
    }
  }

  return { items, warnings };
}

async function fetchRedditOAuthFeeds(options: {
  categories: Array<{ id: string; subreddits: string[] }>;
  fetchImpl: typeof fetch;
}): Promise<{ items: ParsedTrendItem[]; warnings: string[]; attempted: boolean }> {
  const clientId = process.env.REDDIT_CLIENT_ID?.trim();
  const clientSecret = process.env.REDDIT_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return { items: [], warnings: [], attempted: false };
  }

  const subredditTargets: Array<{ subreddit: string; categoryId: string }> = [];
  const seenSubs = new Set<string>();

  for (const cat of options.categories) {
    for (const sub of cat.subreddits) {
      const trimmed = sub.trim();
      if (
        SUBREDDIT_PATTERN.test(trimmed) &&
        !seenSubs.has(trimmed.toLowerCase())
      ) {
        seenSubs.add(trimmed.toLowerCase());
        subredditTargets.push({ subreddit: trimmed, categoryId: cat.id });
        if (subredditTargets.length >= 4) break;
      }
    }
    if (subredditTargets.length >= 4) break;
  }

  if (subredditTargets.length === 0) {
    return { items: [], warnings: [], attempted: false };
  }

  const warnings: string[] = [];
  let accessToken = "";

  try {
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    const tokenRes = await options.fetchImpl(
      "https://www.reddit.com/api/v1/access_token",
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "MSBP-SMM-TrendRadar/1.0",
        },
        body: "grant_type=client_credentials",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      }
    );

    if (!tokenRes.ok) {
      return {
        items: [],
        warnings: [`Reddit OAuth token request returned HTTP ${tokenRes.status}.`],
        attempted: true,
      };
    }

    const tokenData = (await tokenRes.json()) as { access_token?: string };
    accessToken = tokenData.access_token ?? "";
    if (!accessToken) {
      return {
        items: [],
        warnings: ["Reddit OAuth response did not include an access token."],
        attempted: true,
      };
    }
  } catch {
    return {
      items: [],
      warnings: ["Reddit OAuth token request failed or timed out."],
      attempted: true,
    };
  }

  const items: ParsedTrendItem[] = [];
  for (const target of subredditTargets) {
    try {
      const subUrl = `https://oauth.reddit.com/r/${encodeURIComponent(
        target.subreddit
      )}/hot?limit=5`;
      const res = await options.fetchImpl(subUrl, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "User-Agent": "MSBP-SMM-TrendRadar/1.0",
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });

      if (!res.ok) {
        warnings.push(
          `Reddit feed r/${target.subreddit} returned HTTP ${res.status}.`
        );
        continue;
      }

      const payload = (await res.json()) as {
        data?: {
          children?: Array<{
            data?: {
              id?: string;
              title?: string;
              selftext?: string;
              permalink?: string;
              ups?: number;
              num_comments?: number;
              created_utc?: number;
            };
          }>;
        };
      };

      for (const child of payload.data?.children ?? []) {
        const post = child.data;
        if (!post?.id || !post.title) continue;
        const createdAt = post.created_utc
          ? new Date(post.created_utc * 1000)
          : new Date();
        const recencyHours = Math.max(
          0,
          (Date.now() - createdAt.getTime()) / (1000 * 60 * 60)
        );
        const engagement = (post.ups ?? 0) + (post.num_comments ?? 0) * 3;
        const velocityScore = calculateVelocityScore({
          mentionCount: Math.max(10, engagement),
          sourceWeight: 1.1,
          recencyHours,
        });
        const permalink = post.permalink
          ? sanitizeHttpUrl(`https://www.reddit.com${post.permalink}`)
          : "";
        const tags = deriveCandidateTags(
          [post.title, post.selftext ?? ""],
          [target.subreddit]
        );

        items.push({
          source: "reddit",
          scope: "category",
          categoryId: target.categoryId,
          externalId: `reddit-${post.id}`,
          title: post.title.slice(0, 240),
          summary: (post.selftext ?? "").replace(/\s+/g, " ").slice(0, 500),
          sourceUrl: permalink,
          regionCode: "US",
          velocityScore,
          relevanceScore: Math.min(100, Math.round((velocityScore * 0.8 + 12) * 10) / 10),
          tags,
          rawMetadata: {
            subreddit: target.subreddit,
            ups: post.ups ?? 0,
            numComments: post.num_comments ?? 0,
            publishedAt: createdAt.toISOString(),
          },
          publishedAt: createdAt,
        });
      }
    } catch {
      warnings.push(
        `Reddit feed fetch for r/${target.subreddit} failed or timed out.`
      );
    }
  }

  return { items, warnings, attempted: true };
}

function isSourceFresh(
  lastObservedAt: Date | undefined,
  ttlMinutes: number,
  nowMs: number
): boolean {
  if (!lastObservedAt) return false;
  return nowMs - lastObservedAt.getTime() < ttlMinutes * 60 * 1000;
}

/**
 * Refreshes trend feeds and updates hashtag snapshots & co-occurrence edges for a workspace.
 * All external HTTP calls execute OUTSIDE open Prisma RLS transactions with AbortSignal.timeout(8000),
 * and deduplicated results are persisted atomically inside `withTenantRls()`.
 */
export async function refreshWorkspaceTrends(
  tenantId: string,
  options?: RefreshWorkspaceTrendsOptions
): Promise<TrendRefreshSummary> {
  const force = Boolean(options?.force);
  const fetcher = options?.fetchImpl ?? globalThis.fetch;
  const nowMs = Date.now();
  const warnings: string[] = [];
  const sourcesAttempted: string[] = [];
  const sourcesSkippedFresh: string[] = [];

  // 1. Read workspace categories, watched hashtags, and last source freshness inside a short RLS transaction
  const workspaceSnapshot = await withTenantRls(tenantId, async (tx) => {
    const categories = await tx.trendCategory.findMany({
      where: {
        tenantId,
        isActive: true,
        ...(options?.categoryId ? { id: options.categoryId } : {}),
      },
      orderBy: { createdAt: "asc" },
      take: MAX_CATEGORIES_PER_REFRESH,
      select: {
        id: true,
        name: true,
        keywordsJson: true,
        youtubeCategoryId: true,
        subredditsJson: true,
      },
    });

    const watchedHashtags = await tx.trackedHashtag.findMany({
      where: {
        tenantId,
        status: "active",
        origin: "watchlist",
      },
      orderBy: { velocityScore: "desc" },
      take: 10,
      select: {
        tag: true,
      },
    });

    const recentBySource = await tx.trendSignal.groupBy({
      by: ["source"],
      where: { tenantId },
      _max: { observedAt: true },
    });

    const lastObservedBySource = new Map<string, Date>();
    for (const row of recentBySource) {
      if (row._max.observedAt) {
        lastObservedBySource.set(row.source, row._max.observedAt);
      }
    }

    if (options?.categoryId) {
      const catNews = await tx.trendSignal.aggregate({
        where: {
          tenantId,
          source: "google_news",
          categoryId: options.categoryId,
        },
        _max: { observedAt: true },
      });
      if (catNews._max.observedAt) {
        lastObservedBySource.set("google_news", catNews._max.observedAt);
      } else {
        lastObservedBySource.delete("google_news");
      }
    }

    return {
      categories: categories.map((c) => ({
        id: c.id,
        name: c.name,
        keywords: safeJsonParse<string[]>(c.keywordsJson, []),
        youtubeCategoryId: c.youtubeCategoryId,
        subreddits: safeJsonParse<string[]>(c.subredditsJson, []),
      })),
      watchedTags: watchedHashtags.map((h) => h.tag),
      lastObservedBySource,
    };
  });

  // 2. Perform ALL external HTTP fetches OUTSIDE open Prisma transactions
  const collectedItems: ParsedTrendItem[] = [];

  // 2a. Google Trends Daily RSS (2h TTL)
  if (
    force ||
    !isSourceFresh(
      workspaceSnapshot.lastObservedBySource.get("google_trends"),
      GOOGLE_RSS_TTL_MINUTES,
      nowMs
    )
  ) {
    sourcesAttempted.push("google_trends");
    const gtResult = await fetchGoogleTrendsFeed({
      geo: "US",
      fetchImpl: fetcher,
    });
    collectedItems.push(...gtResult.items);
    if (gtResult.warning) warnings.push(gtResult.warning);
  } else {
    sourcesSkippedFresh.push("google_trends");
  }

  // 2b. Google News Category RSS (2h TTL)
  if (
    force ||
    !isSourceFresh(
      workspaceSnapshot.lastObservedBySource.get("google_news"),
      GOOGLE_RSS_TTL_MINUTES,
      nowMs
    )
  ) {
    if (workspaceSnapshot.categories.length > 0) {
      sourcesAttempted.push("google_news");
      const newsResults = await Promise.all(
        workspaceSnapshot.categories.map((cat) =>
          fetchGoogleNewsFeedForCategory({
            categoryId: cat.id,
            categoryName: cat.name,
            keywords: cat.keywords,
            fetchImpl: fetcher,
          })
        )
      );
      for (const nr of newsResults) {
        collectedItems.push(...nr.items);
        if (nr.warning) warnings.push(nr.warning);
      }
    }
  } else {
    sourcesSkippedFresh.push("google_news");
  }

  // 2c. YouTube Data API v3 (6h TTL via SMM_TREND_CACHE_MINUTES)
  const ytTtl = getYouTubeCacheTtlMinutes();
  if (
    force ||
    !isSourceFresh(
      workspaceSnapshot.lastObservedBySource.get("youtube"),
      ytTtl,
      nowMs
    )
  ) {
    sourcesAttempted.push("youtube");
    const ytResult = await fetchYouTubeFeeds({
      categories: workspaceSnapshot.categories,
      watchedTags: workspaceSnapshot.watchedTags,
      fetchImpl: fetcher,
    });
    collectedItems.push(...ytResult.items);
    warnings.push(...ytResult.warnings);
  } else {
    sourcesSkippedFresh.push("youtube");
  }

  // 2d. Optional Reddit OAuth client_credentials adapter (2h TTL, only if configured)
  const hasRedditCreds = Boolean(
    process.env.REDDIT_CLIENT_ID?.trim() &&
      process.env.REDDIT_CLIENT_SECRET?.trim()
  );
  if (hasRedditCreds) {
    if (
      force ||
      !isSourceFresh(
        workspaceSnapshot.lastObservedBySource.get("reddit"),
        REDDIT_TTL_MINUTES,
        nowMs
      )
    ) {
      const redditResult = await fetchRedditOAuthFeeds({
        categories: workspaceSnapshot.categories,
        fetchImpl: fetcher,
      });
      if (redditResult.attempted) {
        sourcesAttempted.push("reddit");
      }
      collectedItems.push(...redditResult.items);
      warnings.push(...redditResult.warnings);
    } else {
      sourcesSkippedFresh.push("reddit");
    }
  }

  // 3. Deduplicate collected items by (source, externalId)
  const dedupedMap = new Map<string, ParsedTrendItem>();
  for (const item of collectedItems) {
    const key = `${item.source}::${item.externalId}`;
    const existing = dedupedMap.get(key);
    if (!existing || item.velocityScore > existing.velocityScore) {
      dedupedMap.set(key, item);
    }
  }
  const dedupedItems = Array.from(dedupedMap.values());

  // 4. Persist deduplicated signals, hashtag snapshots, and co-occurrence edges inside withTenantRls
  let signalsCreated = 0;
  let signalsUpdated = 0;
  let hashtagsUpdated = 0;
  let coOccurrencesUpdated = 0;

  const newTrendEvents: Array<{
    id: string;
    source: string;
    title: string;
    velocityScore: number;
    categoryId: string | null;
  }> = [];
  const trendingHashtagEvents: Array<{
    trackedHashtagId: string;
    tag: string;
    velocityScore: number;
    momentumDeltaPct: number;
    mentionCount7d: number;
  }> = [];

  if (dedupedItems.length > 0) {
    // Aggregate unique tags and co-occurrence pair increments in memory before opening
    // the RLS write transaction so each unique tag and edge is upserted once per refresh.
    const tagStats = new Map<
      string,
      {
        count: number;
        maxVelocity: number;
        source: string;
        categoryId: string | null;
      }
    >();
    const pairDeltas = new Map<
      string,
      { tagA: string; tagB: string; delta: number }
    >();

    for (const item of dedupedItems) {
      const itemTagsSet = new Set<string>();
      for (const rawTag of item.tags) {
        const normalized = normalizeHashtag(rawTag);
        if (!normalized) continue;
        itemTagsSet.add(normalized);
        if (itemTagsSet.size >= 12) break;
      }

      const itemTags = Array.from(itemTagsSet);
      for (const normalized of itemTags) {
        const prev = tagStats.get(normalized);
        if (prev) {
          prev.count += 1;
          prev.maxVelocity = Math.max(prev.maxVelocity, item.velocityScore);
          if (!prev.categoryId && item.categoryId) {
            prev.categoryId = item.categoryId;
          }
        } else {
          tagStats.set(normalized, {
            count: 1,
            maxVelocity: item.velocityScore,
            source:
              item.source === "youtube" ? "youtube_shorts" : item.source,
            categoryId: item.categoryId ?? null,
          });
        }
      }

      for (let i = 0; i < itemTags.length; i += 1) {
        for (let j = i + 1; j < itemTags.length; j += 1) {
          const [tagA, tagB] =
            itemTags[i] < itemTags[j]
              ? [itemTags[i], itemTags[j]]
              : [itemTags[j], itemTags[i]];
          const pairKey = `${tagA}::${tagB}`;
          const prevPair = pairDeltas.get(pairKey);
          if (prevPair) {
            prevPair.delta += 1;
          } else {
            pairDeltas.set(pairKey, { tagA, tagB, delta: 1 });
          }
        }
      }
    }

    const ingestionTime = new Date();
    const expiresAt = new Date(ingestionTime.getTime() + 7 * 24 * 60 * 60 * 1000);

    await withTenantRls(tenantId, async (tx) => {
      const existingSignals = await tx.trendSignal.findMany({
        where: {
          tenantId,
          OR: dedupedItems.map((item) => ({
            source: item.source,
            externalId: item.externalId,
          })),
        },
        select: { source: true, externalId: true },
      });
      const existingKeys = new Set(
        existingSignals.map((s) => `${s.source}::${s.externalId}`)
      );

      for (const item of dedupedItems) {
        const key = `${item.source}::${item.externalId}`;
        const existed = existingKeys.has(key);
        const metadataPayload = {
          ...item.rawMetadata,
          publishedAt: item.publishedAt.toISOString(),
        };

        const saved = await tx.trendSignal.upsert({
          where: {
            tenantId_source_externalId: {
              tenantId,
              source: item.source,
              externalId: item.externalId,
            },
          },
          update: {
            title: item.title,
            summary: item.summary,
            sourceUrl: item.sourceUrl,
            velocityScore: item.velocityScore,
            relevanceScore: item.relevanceScore,
            tagsJson: JSON.stringify(item.tags),
            rawMetadataJson: JSON.stringify(metadataPayload),
            observedAt: ingestionTime,
            expiresAt,
          },
          create: {
            tenantId,
            categoryId: item.categoryId ?? null,
            scope: item.scope,
            source: item.source,
            externalId: item.externalId,
            title: item.title,
            summary: item.summary,
            sourceUrl: item.sourceUrl,
            regionCode: item.regionCode,
            velocityScore: item.velocityScore,
            relevanceScore: item.relevanceScore,
            tagsJson: JSON.stringify(item.tags),
            rawMetadataJson: JSON.stringify(metadataPayload),
            status: "active",
            observedAt: ingestionTime,
            expiresAt,
          },
          select: {
            id: true,
            source: true,
            title: true,
            velocityScore: true,
            categoryId: true,
          },
        });

        if (existed) {
          signalsUpdated += 1;
        } else {
          signalsCreated += 1;
          if (newTrendEvents.length < 5) {
            newTrendEvents.push(saved);
          }
        }
      }

      const tagIdMap = new Map<string, string>();
      const sortedTagEntries = Array.from(tagStats.entries()).sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0
      );
      for (const [tag, stat] of sortedTagEntries) {
        const tracked = await ensureTrackedHashtagInTx(
          tx,
          tenantId,
          tag,
          stat.categoryId,
          stat.maxVelocity
        );
        tagIdMap.set(tag, tracked.id);

        const snap = await recordHashtagSnapshotInTx(tx, {
          tenantId,
          trackedHashtagId: tracked.id,
          source: stat.source,
          mentionCount: stat.count * 10,
          velocityScore: stat.maxVelocity,
          capturedAt: ingestionTime,
        });
        hashtagsUpdated += 1;

        if (
          (snap.velocityScore >= 75 || snap.momentumDeltaPct >= 20) &&
          trendingHashtagEvents.length < 5
        ) {
          trendingHashtagEvents.push({
            trackedHashtagId: tracked.id,
            tag: snap.tag,
            velocityScore: snap.velocityScore,
            momentumDeltaPct: snap.momentumDeltaPct,
            mentionCount7d: snap.mentionCount7d,
          });
        }
      }

      if (pairDeltas.size > 0) {
        coOccurrencesUpdated = await upsertHashtagCoOccurrenceDeltasInTx(
          tx,
          tenantId,
          tagIdMap,
          pairDeltas.values()
        );
      }
    });
  }

  // 5. Emit AsyncAPI v3 domain events for newly detected trends and trending hashtags
  for (const evt of newTrendEvents) {
    await publishSmmEvent({
      tenantId,
      eventType: "smm.trend.detected.v1",
      correlationId: options?.correlationId,
      payload: {
        trendSignalId: evt.id,
        source: evt.source,
        title: evt.title,
        velocityScore: evt.velocityScore,
        categoryId: evt.categoryId,
      },
    });
  }

  for (const hEvt of trendingHashtagEvents) {
    await publishSmmEvent({
      tenantId,
      eventType: "smm.hashtag.trending.v1",
      correlationId: options?.correlationId,
      payload: hEvt,
    });
  }

  // 5b. Official Instagram Hashtag Discovery (gracefully skipped if Instagram isn't connected)
  try {
    const igRes = await refreshInstagramHashtagSignals(tenantId, {
      maxTagsPerRun: 3,
      fetchImpl: options?.fetchImpl,
    });
    if (igRes.connected) {
      sourcesAttempted.push("instagram_api");
      signalsCreated += igRes.signalsCreated;
      signalsUpdated += igRes.signalsUpdated;
      hashtagsUpdated += igRes.hashtagsUpdated;
      if (igRes.warnings.length > 0) {
        warnings.push(...igRes.warnings);
      }
    }
  } catch {
    warnings.push(
      "Instagram hashtag discovery skipped due to a temporary upstream error."
    );
  }

  return {
    tenantId,
    refreshedAt: new Date().toISOString(),
    forced: force,
    sourcesAttempted,
    sourcesSkippedFresh,
    signalsCreated,
    signalsUpdated,
    hashtagsUpdated,
    coOccurrencesUpdated,
    warnings,
  };
}
