import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import { checkRateLimit, problemJson } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import {
  ALLOWED_MEDIA_MIME_TYPES,
  createPresignedUpload,
  getMediaStorageStatus,
  MediaQuotaExceededError,
  MediaStorageUnavailableError,
  MediaValidationError,
} from "@/lib/smm/media-storage";
import { MAX_VIDEO_FILE_SIZE_BYTES } from "@/lib/smm/video-specs";

const INSTANCE = "/api/v1/media/presign";

const presignSchema = z.object({
  fileName: z
    .string()
    .trim()
    .min(1, "fileName is required")
    .max(200, "fileName must not exceed 200 characters"),
  mimeType: z
    .string()
    .trim()
    .toLowerCase()
    .refine(
      (value) => (ALLOWED_MEDIA_MIME_TYPES as readonly string[]).includes(value),
      {
        message: `Unsupported mimeType. Allowed: ${ALLOWED_MEDIA_MIME_TYPES.join(", ")}`,
      }
    ),
  fileSizeBytes: z
    .number()
    .int("fileSizeBytes must be an integer")
    .positive("fileSizeBytes must be greater than 0")
    .max(
      MAX_VIDEO_FILE_SIZE_BYTES,
      `fileSizeBytes must not exceed ${MAX_VIDEO_FILE_SIZE_BYTES} bytes (100 MB)`
    ),
});

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, { instance: INSTANCE });
  if (!auth.ok) return auth.response;

  const workspace = await withTenantRls(auth.tenantId, (tx) =>
    tx.workspace.findUnique({
      where: { id: auth.tenantId },
      select: { storageUsedBytes: true, storageQuotaBytes: true },
    })
  );

  const usedBytes = workspace?.storageUsedBytes ?? 0;
  const quotaBytes = workspace?.storageQuotaBytes ?? 10_737_418_240;

  return NextResponse.json(
    {
      storageStatus: getMediaStorageStatus(),
      maxFileSizeBytes: MAX_VIDEO_FILE_SIZE_BYTES,
      allowedMimeTypes: ALLOWED_MEDIA_MIME_TYPES,
      quota: {
        usedBytes,
        quotaBytes,
        remainingBytes: Math.max(quotaBytes - usedBytes, 0),
      },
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

  const rate = checkRateLimit({
    key: `media-presign:${auth.tenantId}`,
    maxRequests: 60,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    return problemJson({
      status: 429,
      code: "ERR-4290",
      title: "Too Many Upload Presign Requests",
      detail:
        "You have requested too many media upload URLs in the last minute. Please wait and try again.",
      instance: INSTANCE,
      headers: { "Retry-After": String(rate.retryAfterSeconds) },
    });
  }

  const body = await request.json().catch(() => null);
  const parsed = presignSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Media Presign Payload",
      detail: "Check the file name, MIME type, and file size (max 100 MB).",
      instance: INSTANCE,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  try {
    const presign = await createPresignedUpload({
      tenantId: auth.tenantId,
      fileName: parsed.data.fileName,
      mimeType: parsed.data.mimeType,
      fileSizeBytes: parsed.data.fileSizeBytes,
      origin: request.nextUrl.origin,
    });

    return NextResponse.json(
      {
        ...presign,
        storageStatus: getMediaStorageStatus(),
      },
      {
        status: 201,
        headers: { "X-Tenant-ID": auth.tenantId },
      }
    );
  } catch (error) {
    if (error instanceof MediaValidationError) {
      return problemJson({
        status: 400,
        code: "ERR-4001",
        title: "Invalid Media Upload Parameters",
        detail: error.message,
        instance: INSTANCE,
        validationErrors: [{ field: error.field, reason: error.message }],
      });
    }

    if (error instanceof MediaQuotaExceededError) {
      return problemJson({
        status: 413,
        code: "ERR-4130",
        title: "Workspace Storage Quota Exceeded",
        detail: error.message,
        instance: INSTANCE,
        headers: {
          "X-Storage-Used-Bytes": String(error.usedBytes),
          "X-Storage-Quota-Bytes": String(error.quotaBytes),
        },
      });
    }

    if (error instanceof MediaStorageUnavailableError) {
      return problemJson({
        status: 503,
        code: "ERR-5030",
        title: "Direct Media Upload Unavailable",
        detail: error.message,
        instance: INSTANCE,
      });
    }

    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Media Presign Failed",
      detail: "Unable to create a media upload URL right now.",
      instance: INSTANCE,
    });
  }
}
