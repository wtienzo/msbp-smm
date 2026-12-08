import crypto from "node:crypto";
import path from "node:path";
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { withTenantRls } from "@/lib/prisma";
import {
  MAX_VIDEO_FILE_SIZE_BYTES,
  validateExternalMediaUrl,
} from "./video-specs";

export type ActiveUploadProvider = "cloudflare_r2" | "local_dev" | "external_only";

export const ALLOWED_MEDIA_MIME_TYPES = [
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type AllowedMediaMimeType = (typeof ALLOWED_MEDIA_MIME_TYPES)[number];

const MIME_TO_EXTENSION: Record<AllowedMediaMimeType, string> = {
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

const EXTENSION_TO_MIME: Record<string, AllowedMediaMimeType> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

const LOCAL_STORAGE_KEY_PATTERN = /^[a-zA-Z0-9._-]{1,180}$/;

export interface MediaStorageStatus {
  activeUploadProvider: ActiveUploadProvider;
  r2Configured: boolean;
}

export interface CreatePresignedUploadParams {
  tenantId: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  origin?: string;
}

export interface PresignedUploadResult {
  provider: "cloudflare_r2" | "local_dev";
  uploadUrl: string;
  method: "PUT";
  headers: Record<string, string>;
  storageKey: string;
  publicUrl: string;
  expiresInSeconds: number;
}

export class MediaValidationError extends Error {
  readonly status = 400;
  readonly code = "ERR-4001";
  readonly field: string;

  constructor(detail: string, field = "fileSizeBytes") {
    super(detail);
    this.name = "MediaValidationError";
    this.field = field;
  }
}

export class MediaQuotaExceededError extends Error {
  readonly status = 413;
  readonly code = "ERR-4130";
  readonly usedBytes: number;
  readonly quotaBytes: number;
  readonly requestedBytes: number;

  constructor(usedBytes: number, quotaBytes: number, requestedBytes: number) {
    super(
      `Workspace storage quota exceeded. Used ${usedBytes} of ${quotaBytes} bytes; upload requires ${requestedBytes} additional bytes.`
    );
    this.name = "MediaQuotaExceededError";
    this.usedBytes = usedBytes;
    this.quotaBytes = quotaBytes;
    this.requestedBytes = requestedBytes;
  }
}

export class MediaStorageUnavailableError extends Error {
  readonly status = 503;
  readonly code = "ERR-5030";

  constructor(detail: string) {
    super(detail);
    this.name = "MediaStorageUnavailableError";
  }
}

interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  publicBaseUrl?: string;
}

function getR2Config(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const bucketName = process.env.R2_BUCKET_NAME?.trim();

  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
    return null;
  }

  const publicBaseUrl = process.env.R2_PUBLIC_BASE_URL?.trim() || undefined;
  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucketName,
    publicBaseUrl,
  };
}

function buildR2Client(cfg: R2Config): S3Client {
  return new S3Client({
    region: "auto",
    endpoint: `https://${cfg.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });
}

export const R2_PRIVATE_URL_PREFIX = "r2://";

export function isLocalDevMediaAllowed(): boolean {
  return process.env.NODE_ENV !== "production";
}

export function getLocalMediaDirectory(): string {
  return path.resolve(process.cwd(), ".local-uploads");
}

export function resolveSafeLocalFilePath(safeKey: string): string | null {
  const validated = sanitizeLocalStorageKey(safeKey);
  if (!validated) return null;
  const baseDir = getLocalMediaDirectory();
  const resolved = path.resolve(baseDir, validated);
  if (!resolved.startsWith(`${baseDir}${path.sep}`)) {
    return null;
  }
  return resolved;
}

/**
 * Strictly validates a local_dev storage key against path traversal (.., /, \, null bytes).
 */
export function sanitizeLocalStorageKey(key: string): string | null {
  if (typeof key !== "string") return null;
  const trimmed = key.trim();
  if (
    !trimmed ||
    trimmed.includes("..") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    !LOCAL_STORAGE_KEY_PATTERN.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

/**
 * Verifies a local_dev storage key is explicitly bound to the authenticated tenant.
 */
export function assertLocalKeyBelongsToTenant(
  safeKey: string,
  tenantId: string
): boolean {
  if (!safeKey || !tenantId) return false;
  return safeKey.startsWith(`${tenantId}__`);
}

export function getMimeTypeForStorageKey(key: string): AllowedMediaMimeType {
  const ext = path.extname(key).toLowerCase();
  return EXTENSION_TO_MIME[ext] ?? "video/mp4";
}

export function isAllowedMediaMimeType(
  value: string
): value is AllowedMediaMimeType {
  return (ALLOWED_MEDIA_MIME_TYPES as readonly string[]).includes(value);
}

/**
 * Returns the active direct-upload provider based on Cloudflare R2 credentials
 * and runtime environment. In production without R2, falls back to external_only.
 */
export function getMediaStorageStatus(): MediaStorageStatus {
  const r2Configured = getR2Config() !== null;
  if (r2Configured) {
    return { activeUploadProvider: "cloudflare_r2", r2Configured: true };
  }
  if (isLocalDevMediaAllowed()) {
    return { activeUploadProvider: "local_dev", r2Configured: false };
  }
  return { activeUploadProvider: "external_only", r2Configured: false };
}

function resolveSafeExtension(
  fileName: string,
  mimeType: AllowedMediaMimeType
): string {
  const rawExt = path.extname(fileName).toLowerCase();
  if (rawExt in EXTENSION_TO_MIME) {
    return rawExt;
  }
  return MIME_TO_EXTENSION[mimeType];
}

function sanitizeBaseName(fileName: string): string {
  const ext = path.extname(fileName);
  const base = path
    .basename(fileName, ext)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "media";
}

/**
 * Generates a fresh presigned GET URL for an R2 object key.
 */
export async function createPresignedGetUrl(
  storageKey: string,
  expiresInSeconds = 3600
): Promise<string> {
  const r2 = getR2Config();
  if (!r2) {
    throw new MediaStorageUnavailableError(
      "Cloudflare R2 is not configured for presigned downloads."
    );
  }
  const client = buildR2Client(r2);
  const command = new GetObjectCommand({
    Bucket: r2.bucketName,
    Key: storageKey,
  });
  return getSignedUrl(client, command, { expiresIn: expiresInSeconds });
}

export const createPresignedDownloadUrl = createPresignedGetUrl;

/**
 * Derives the canonical persisted publicUrl for a Cloudflare R2 storage key.
 * Uses R2_PUBLIC_BASE_URL when configured; otherwise stores a canonical private
 * sentinel (`r2://<storageKey>`) so expiring presigned GET URLs are never persisted in DB.
 */
export function deriveR2StoredPublicUrl(storageKey: string): string {
  const r2 = getR2Config();
  if (!r2) {
    throw new MediaStorageUnavailableError(
      "Cloudflare R2 is not configured."
    );
  }
  if (r2.publicBaseUrl) {
    const validatedBase = validateExternalMediaUrl(r2.publicBaseUrl);
    if (validatedBase.ok) {
      return `${r2.publicBaseUrl.replace(/\/+$/, "")}/${storageKey}`;
    }
  }
  return `${R2_PRIVATE_URL_PREFIX}${storageKey}`;
}

/**
 * Resolves the playback/download URL for a persisted MediaAsset on read.
 * For private Cloudflare R2 assets (no R2_PUBLIC_BASE_URL), generates a fresh
 * presigned GET URL on demand instead of returning a stale DB URL.
 */
export async function resolveMediaAssetPublicUrl(asset: {
  storageProvider: string;
  storageKey: string;
  publicUrl: string;
}): Promise<string> {
  if (asset.storageProvider !== "cloudflare_r2" || !asset.storageKey) {
    return asset.publicUrl;
  }

  const r2 = getR2Config();
  if (!r2) {
    return asset.publicUrl;
  }

  if (r2.publicBaseUrl) {
    const validatedBase = validateExternalMediaUrl(r2.publicBaseUrl);
    if (validatedBase.ok) {
      return `${r2.publicBaseUrl.replace(/\/+$/, "")}/${asset.storageKey}`;
    }
  }

  return createPresignedGetUrl(asset.storageKey, 3600);
}

/**
 * Verifies file size ceiling (100 MB) + workspace storage quota under PostgreSQL RLS,
 * then returns a presigned PUT upload target (Cloudflare R2 or local_dev fallback).
 */
export async function createPresignedUpload(
  params: CreatePresignedUploadParams
): Promise<PresignedUploadResult> {
  const mimeType = params.mimeType.trim().toLowerCase();
  if (!isAllowedMediaMimeType(mimeType)) {
    throw new MediaValidationError(
      `Unsupported media MIME type "${params.mimeType}". Allowed: ${ALLOWED_MEDIA_MIME_TYPES.join(", ")}.`,
      "mimeType"
    );
  }

  if (
    typeof params.fileSizeBytes !== "number" ||
    !Number.isFinite(params.fileSizeBytes) ||
    params.fileSizeBytes <= 0
  ) {
    throw new MediaValidationError(
      "fileSizeBytes must be a positive integer.",
      "fileSizeBytes"
    );
  }

  if (params.fileSizeBytes > MAX_VIDEO_FILE_SIZE_BYTES) {
    throw new MediaValidationError(
      `File size exceeds the 100 MB (${MAX_VIDEO_FILE_SIZE_BYTES} bytes) upload ceiling.`,
      "fileSizeBytes"
    );
  }

  const status = getMediaStorageStatus();
  if (status.activeUploadProvider === "external_only") {
    throw new MediaStorageUnavailableError(
      "Direct uploads require Cloudflare R2 configuration in production. Attach an external HTTPS media URL instead."
    );
  }

  // Enforce workspace storage quota inside short PostgreSQL 16 RLS transaction
  const workspace = await withTenantRls(params.tenantId, (tx) =>
    tx.workspace.findUnique({
      where: { id: params.tenantId },
      select: { storageUsedBytes: true, storageQuotaBytes: true },
    })
  );

  if (!workspace) {
    throw new MediaValidationError("Workspace does not exist.", "tenantId");
  }

  if (
    workspace.storageUsedBytes + params.fileSizeBytes >
    workspace.storageQuotaBytes
  ) {
    throw new MediaQuotaExceededError(
      workspace.storageUsedBytes,
      workspace.storageQuotaBytes,
      params.fileSizeBytes
    );
  }

  const ext = resolveSafeExtension(params.fileName, mimeType);
  const safeBase = sanitizeBaseName(params.fileName);
  const uniqueId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);

  const r2 = getR2Config();
  if (r2) {
    const storageKey = `${params.tenantId}/${uniqueId}-${safeBase}${ext}`;
    const client = buildR2Client(r2);
    const expiresInSeconds = 900;

    const putCommand = new PutObjectCommand({
      Bucket: r2.bucketName,
      Key: storageKey,
      ContentType: mimeType,
      ContentLength: params.fileSizeBytes,
    });
    const uploadUrl = await getSignedUrl(client, putCommand, {
      expiresIn: expiresInSeconds,
    });

    const publicUrl = await resolveMediaAssetPublicUrl({
      storageProvider: "cloudflare_r2",
      storageKey,
      publicUrl: deriveR2StoredPublicUrl(storageKey),
    });

    return {
      provider: "cloudflare_r2",
      uploadUrl,
      method: "PUT",
      headers: {
        "Content-Type": mimeType,
      },
      storageKey,
      publicUrl,
      expiresInSeconds,
    };
  }

  // Development-only local upload target (strictly flat key prefixed with tenantId__)
  const localKey = `${params.tenantId}__${uniqueId}-${safeBase}${ext}`;
  const relativePath = `/api/v1/media/local/${localKey}`;
  const origin = params.origin?.replace(/\/+$/, "");
  const uploadUrl = origin ? `${origin}${relativePath}` : relativePath;

  return {
    provider: "local_dev",
    uploadUrl,
    method: "PUT",
    headers: {
      "Content-Type": mimeType,
    },
    storageKey: localKey,
    publicUrl: relativePath,
    expiresInSeconds: 900,
  };
}
