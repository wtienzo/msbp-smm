import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import {
  encodeCursor,
  handleIdempotency,
  parsePaginationParams,
  problemJson,
  safeJsonParse,
} from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import {
  ALLOWED_MEDIA_MIME_TYPES,
  assertLocalKeyBelongsToTenant,
  createPresignedDownloadUrl,
  isLocalDevMediaAllowed,
  MediaQuotaExceededError,
  sanitizeLocalStorageKey,
} from "@/lib/smm/media-storage";
import { SMM_PLATFORMS, type SmmPlatform } from "@/lib/smm/post-studio";
import {
  evaluateVideoSpecs,
  MAX_VIDEO_FILE_SIZE_BYTES,
  validateExternalMediaUrl,
} from "@/lib/smm/video-specs";

const INSTANCE = "/api/v1/media/attach";

const STORAGE_PROVIDERS = [
  "external_url",
  "cloudflare_r2",
  "local_dev",
] as const;

const attachMediaSchema = z.object({
  storageProvider: z
    .enum(STORAGE_PROVIDERS)
    .optional()
    .default("external_url"),
  publicUrl: z.string().trim().max(2048).optional(),
  storageKey: z.string().trim().max(300).optional(),
  fileName: z.string().trim().max(200).optional(),
  mimeType: z
    .string()
    .trim()
    .toLowerCase()
    .refine(
      (value) => (ALLOWED_MEDIA_MIME_TYPES as readonly string[]).includes(value),
      {
        message: `Unsupported mimeType. Allowed: ${ALLOWED_MEDIA_MIME_TYPES.join(", ")}`,
      }
    )
    .optional()
    .default("video/mp4"),
  fileSizeBytes: z
    .number()
    .int()
    .positive()
    .max(
      MAX_VIDEO_FILE_SIZE_BYTES,
      `fileSizeBytes must not exceed ${MAX_VIDEO_FILE_SIZE_BYTES} bytes (100 MB)`
    )
    .nullable()
    .optional(),
  durationSec: z.number().positive().max(3600).nullable().optional(),
  width: z.number().int().positive().max(8192).nullable().optional(),
  height: z.number().int().positive().max(8192).nullable().optional(),
  aspectRatio: z.string().trim().max(24).optional(),
  manualSpecConfirmed: z.boolean().optional().default(false),
  platform: z.enum(SMM_PLATFORMS).optional(),
  scheduledPostId: z.string().trim().min(1).nullable().optional(),
});

class AttachMediaDomainError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;

  constructor(status: number, code: string, title: string, detail: string) {
    super(detail);
    this.status = status;
    this.code = code;
    this.title = title;
  }
}

function serializeMediaAsset(asset: {
  id: string;
  tenantId: string;
  source: string;
  storageProvider: string;
  storageKey: string;
  publicUrl: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  aspectRatio: string;
  specCheckMode: string;
  specWarningsJson: string;
  externalJobId: string | null;
  externalJobStatus: string | null;
  createdAt: Date;
}) {
  return {
    id: asset.id,
    tenantId: asset.tenantId,
    source: asset.source,
    storageProvider: asset.storageProvider,
    storageKey: asset.storageKey,
    publicUrl: asset.publicUrl,
    fileName: asset.fileName,
    mimeType: asset.mimeType,
    fileSizeBytes: asset.fileSizeBytes,
    durationSec: asset.durationSec,
    width: asset.width,
    height: asset.height,
    aspectRatio: asset.aspectRatio,
    specCheckMode: asset.specCheckMode,
    specWarnings: safeJsonParse<string[]>(asset.specWarningsJson, []),
    externalJobId: asset.externalJobId,
    externalJobStatus: asset.externalJobStatus,
    createdAt: asset.createdAt,
  };
}

function inferFileNameFromUrl(rawUrl: string, fallback = "media-asset.mp4"): string {
  try {
    const parsed = new URL(rawUrl);
    const base = path.basename(parsed.pathname);
    if (base && base !== "/" && base.length <= 180) {
      return base;
    }
  } catch {
    // ignore
  }
  return fallback;
}

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, { instance: INSTANCE });
  if (!auth.ok) return auth.response;

  const { limit, cursor } = parsePaginationParams(request);
  const { searchParams } = new URL(request.url);
  const providerParam = searchParams.get("storageProvider")?.trim();

  const baseWhere = {
    tenantId: auth.tenantId,
    ...(providerParam &&
    (STORAGE_PROVIDERS as readonly string[]).includes(providerParam)
      ? { storageProvider: providerParam }
      : {}),
  };

  const pageWhere = cursor
    ? {
        ...baseWhere,
        OR: [
          { createdAt: { lt: new Date(cursor.ts) } },
          { createdAt: new Date(cursor.ts), id: { lt: cursor.id } },
        ],
      }
    : baseWhere;

  const { rows, total } = await withTenantRls(auth.tenantId, async (tx) => {
    const [items, count] = await Promise.all([
      tx.mediaAsset.findMany({
        where: pageWhere,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1,
      }),
      tx.mediaAsset.count({ where: baseWhere }),
    ]);
    return { rows: items, total: count };
  });

  const hasMore = rows.length > limit;
  const pageItems = hasMore ? rows.slice(0, limit) : rows;
  const lastItem = pageItems[pageItems.length - 1];
  const nextCursor =
    hasMore && lastItem
      ? encodeCursor({ id: lastItem.id, ts: lastItem.createdAt.getTime() })
      : null;

  return NextResponse.json(
    {
      mediaAssets: pageItems.map(serializeMediaAsset),
      nextCursor,
      total,
    },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}

export async function POST(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance: INSTANCE,
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = attachMediaSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Media Attach Payload",
      detail: "Check the media URL, storage provider, or metadata fields.",
      instance: INSTANCE,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const data = parsed.data;
  let resolvedSource: "external_url" | "manual_upload" = "external_url";
  let resolvedPublicUrl = "";
  let resolvedStorageKey = "";
  let isViewerPage = false;
  let providerHint = "external_https";
  let specCheckMode: "automated" | "manual_confirmed" | "unverified" =
    "unverified";

  if (data.storageProvider === "external_url") {
    if (!data.publicUrl) {
      return problemJson({
        status: 400,
        code: "ERR-4001",
        title: "Missing External Media URL",
        detail: "Provide an HTTPS publicUrl when attaching external media.",
        instance: INSTANCE,
        validationErrors: [
          { field: "publicUrl", reason: "publicUrl is required" },
        ],
      });
    }

    const urlCheck = validateExternalMediaUrl(data.publicUrl);
    if (!urlCheck.ok) {
      return problemJson({
        status: 400,
        code: "ERR-4001",
        title: "Unsafe or Invalid Media URL",
        detail: urlCheck.reason,
        instance: INSTANCE,
        validationErrors: [{ field: "publicUrl", reason: urlCheck.reason }],
      });
    }

    resolvedSource = "external_url";
    resolvedPublicUrl = urlCheck.normalizedUrl;
    resolvedStorageKey = "";
    isViewerPage = urlCheck.isViewerPage;
    providerHint = urlCheck.providerHint;
    specCheckMode = isViewerPage
      ? data.manualSpecConfirmed
        ? "manual_confirmed"
        : "unverified"
      : "automated";
  } else if (data.storageProvider === "local_dev") {
    if (!isLocalDevMediaAllowed()) {
      return problemJson({
        status: 404,
        code: "ERR-4040",
        title: "Local Dev Storage Disabled",
        detail:
          "Local development media storage is disabled in production. Use Cloudflare R2 or an external HTTPS URL.",
        instance: INSTANCE,
      });
    }

    const safeKey = data.storageKey
      ? sanitizeLocalStorageKey(data.storageKey)
      : null;
    if (!safeKey || !assertLocalKeyBelongsToTenant(safeKey, auth.tenantId)) {
      return problemJson({
        status: 400,
        code: "ERR-4001",
        title: "Invalid Local Media Storage Key",
        detail:
          "Provide a valid workspace-scoped local_dev storageKey returned by /api/v1/media/presign.",
        instance: INSTANCE,
        validationErrors: [
          { field: "storageKey", reason: "Invalid or unauthorized storageKey" },
        ],
      });
    }

    resolvedSource = "manual_upload";
    resolvedStorageKey = safeKey;
    resolvedPublicUrl = `/api/v1/media/local/${safeKey}`;
    isViewerPage = false;
    providerHint = "local_dev";
    specCheckMode = data.manualSpecConfirmed ? "manual_confirmed" : "automated";
  } else {
    // cloudflare_r2
    const key = data.storageKey?.trim() ?? "";
    if (
      !key ||
      key.includes("..") ||
      key.includes("\\") ||
      !key.startsWith(`${auth.tenantId}/`)
    ) {
      return problemJson({
        status: 400,
        code: "ERR-4001",
        title: "Invalid R2 Storage Key",
        detail:
          "Provide a valid workspace-scoped Cloudflare R2 storageKey returned by /api/v1/media/presign.",
        instance: INSTANCE,
        validationErrors: [
          { field: "storageKey", reason: "Invalid or unauthorized R2 key" },
        ],
      });
    }

    let r2PublicUrl = "";
    if (data.publicUrl) {
      const urlCheck = validateExternalMediaUrl(data.publicUrl);
      if (!urlCheck.ok) {
        return problemJson({
          status: 400,
          code: "ERR-4001",
          title: "Invalid R2 Public URL",
          detail: urlCheck.reason,
          instance: INSTANCE,
          validationErrors: [{ field: "publicUrl", reason: urlCheck.reason }],
        });
      }
      r2PublicUrl = urlCheck.normalizedUrl;
    } else {
      try {
        r2PublicUrl = await createPresignedDownloadUrl(key, 3600);
      } catch {
        return problemJson({
          status: 400,
          code: "ERR-4001",
          title: "Missing R2 Public URL",
          detail:
            "Provide publicUrl or configure Cloudflare R2 credentials before attaching an R2 asset.",
          instance: INSTANCE,
        });
      }
    }

    resolvedSource = "manual_upload";
    resolvedStorageKey = key;
    resolvedPublicUrl = r2PublicUrl;
    isViewerPage = false;
    providerHint = "cloudflare_r2";
    specCheckMode = data.manualSpecConfirmed ? "manual_confirmed" : "automated";
  }

  const resolvedFileName =
    data.fileName ||
    (resolvedStorageKey
      ? path.basename(resolvedStorageKey)
      : inferFileNameFromUrl(resolvedPublicUrl));

  try {
    return await handleIdempotency(
      request,
      auth.tenantId,
      async () => {
        const result = await withTenantRls(auth.tenantId, async (tx) => {
          let targetPost: {
            id: string;
            platform: string;
            status: string;
          } | null = null;

          if (data.scheduledPostId) {
            targetPost = await tx.scheduledPost.findFirst({
              where: {
                id: data.scheduledPostId,
                tenantId: auth.tenantId,
              },
              select: { id: true, platform: true, status: true },
            });
            if (!targetPost) {
              throw new AttachMediaDomainError(
                404,
                "ERR-4040",
                "Scheduled Post Not Found",
                "The specified scheduled post does not exist in this workspace."
              );
            }
          }

          const bytesToCharge =
            data.storageProvider !== "external_url" && data.fileSizeBytes
              ? data.fileSizeBytes
              : 0;

          if (bytesToCharge > 0) {
            const workspace = await tx.workspace.findUnique({
              where: { id: auth.tenantId },
              select: { storageUsedBytes: true, storageQuotaBytes: true },
            });
            if (!workspace) {
              throw new AttachMediaDomainError(
                404,
                "ERR-4040",
                "Workspace Not Found",
                "Workspace does not exist."
              );
            }
            if (
              workspace.storageUsedBytes + bytesToCharge >
              workspace.storageQuotaBytes
            ) {
              throw new MediaQuotaExceededError(
                workspace.storageUsedBytes,
                workspace.storageQuotaBytes,
                bytesToCharge
              );
            }

            await tx.workspace.update({
              where: { id: auth.tenantId },
              data: {
                storageUsedBytes: { increment: bytesToCharge },
              },
            });
          }

          const effectivePlatform = (
            targetPost &&
            (SMM_PLATFORMS as readonly string[]).includes(targetPost.platform)
              ? targetPost.platform
              : (data.platform ?? "youtube_shorts")
          ) as SmmPlatform;

          const specEval = evaluateVideoSpecs({
            platform: effectivePlatform,
            width: data.width ?? null,
            height: data.height ?? null,
            durationSec: data.durationSec ?? null,
            fileSizeBytes: data.fileSizeBytes ?? null,
          });

          const mediaAsset = await tx.mediaAsset.create({
            data: {
              tenantId: auth.tenantId,
              source: resolvedSource,
              storageProvider: data.storageProvider,
              storageKey: resolvedStorageKey,
              publicUrl: resolvedPublicUrl,
              fileName: resolvedFileName,
              mimeType: data.mimeType,
              fileSizeBytes: data.fileSizeBytes ?? null,
              durationSec: data.durationSec ?? null,
              width: data.width ?? null,
              height: data.height ?? null,
              aspectRatio: specEval.aspectRatio ?? data.aspectRatio ?? "9:16",
              specCheckMode,
              specWarningsJson: JSON.stringify(specEval.warnings),
            },
          });

          if (targetPost) {
            await tx.scheduledPost.update({
              where: { id: targetPost.id },
              data: {
                mediaAssetId: mediaAsset.id,
                ...(targetPost.status === "draft" ? { status: "ready" } : {}),
              },
            });
          }

          return {
            mediaAsset,
            specWarnings: specEval.warnings,
            linkedPostId: targetPost?.id ?? null,
          };
        });

        return {
          status: 201,
          body: {
            mediaAsset: serializeMediaAsset(result.mediaAsset),
            isViewerPage,
            providerHint,
            specWarnings: result.specWarnings,
            linkedPostId: result.linkedPostId,
          },
        };
      },
      parsed.data
    );
  } catch (error) {
    if (error instanceof MediaQuotaExceededError) {
      return problemJson({
        status: 413,
        code: "ERR-4130",
        title: "Workspace Storage Quota Exceeded",
        detail: error.message,
        instance: INSTANCE,
      });
    }

    if (error instanceof AttachMediaDomainError) {
      return problemJson({
        status: error.status,
        code: error.code,
        title: error.title,
        detail: error.message,
        instance: INSTANCE,
      });
    }

    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Media Attach Failed",
      detail: "Unable to attach the media asset right now.",
      instance: INSTANCE,
    });
  }
}
