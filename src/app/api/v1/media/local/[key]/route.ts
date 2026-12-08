import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { withTenantRls } from "@/lib/prisma";
import { problemJson } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import {
  assertLocalKeyBelongsToTenant,
  getLocalMediaDirectory,
  getMimeTypeForStorageKey,
  isAllowedMediaMimeType,
  isLocalDevMediaAllowed,
  sanitizeLocalStorageKey,
} from "@/lib/smm/media-storage";
import { MAX_VIDEO_FILE_SIZE_BYTES } from "@/lib/smm/video-specs";

function resolveSafeLocalFilePath(safeKey: string): string | null {
  const baseDir = getLocalMediaDirectory();
  const resolved = path.resolve(baseDir, safeKey);
  if (!resolved.startsWith(`${baseDir}${path.sep}`)) {
    return null;
  }
  return resolved;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ key: string }> }
) {
  const { key } = await context.params;
  const instance = `/api/v1/media/local/${encodeURIComponent(key)}`;

  // Fail closed in production — local_dev route must never serve files in production
  if (!isLocalDevMediaAllowed()) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Not Found",
      detail: "Local development media storage is not available in production.",
      instance,
    });
  }

  const auth = await requireWorkspaceAuth(request, { instance });
  if (!auth.ok) return auth.response;

  const safeKey = sanitizeLocalStorageKey(key);
  if (!safeKey) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Media Key",
      detail: "Storage key contains disallowed path or control characters.",
      instance,
    });
  }

  if (!assertLocalKeyBelongsToTenant(safeKey, auth.tenantId)) {
    return problemJson({
      status: 403,
      code: "ERR-4030",
      title: "Cross-Tenant Media Access Denied",
      detail: "This media asset does not belong to the active workspace.",
      instance,
    });
  }

  const filePath = resolveSafeLocalFilePath(safeKey);
  if (!filePath) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Media Path",
      detail: "Storage key resolved outside the local media directory.",
      instance,
    });
  }

  try {
    const fileBytes = await fs.readFile(filePath);
    const contentType = getMimeTypeForStorageKey(safeKey);
    return new NextResponse(fileBytes, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(fileBytes.byteLength),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=3600",
        "X-Tenant-ID": auth.tenantId,
      },
    });
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === "ENOENT") {
      return problemJson({
        status: 404,
        code: "ERR-4040",
        title: "Media File Not Found",
        detail: "The requested local media file does not exist.",
        instance,
      });
    }

    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Media Read Failed",
      detail: "Unable to read the local media file right now.",
      instance,
    });
  }
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ key: string }> }
) {
  const { key } = await context.params;
  const instance = `/api/v1/media/local/${encodeURIComponent(key)}`;

  // Fail closed in production — local_dev route must never accept uploads in production
  if (!isLocalDevMediaAllowed()) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Not Found",
      detail: "Local development media storage is not available in production.",
      instance,
    });
  }

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const safeKey = sanitizeLocalStorageKey(key);
  if (!safeKey) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Media Key",
      detail: "Storage key contains disallowed path or control characters.",
      instance,
    });
  }

  if (!assertLocalKeyBelongsToTenant(safeKey, auth.tenantId)) {
    return problemJson({
      status: 403,
      code: "ERR-4030",
      title: "Cross-Tenant Media Upload Denied",
      detail: "This upload key does not belong to the active workspace.",
      instance,
    });
  }

  const contentTypeHeader = request.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (contentTypeHeader && !isAllowedMediaMimeType(contentTypeHeader)) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Unsupported Content-Type",
      detail: `Unsupported media Content-Type "${contentTypeHeader}".`,
      instance,
    });
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (
      !Number.isNaN(declaredLength) &&
      declaredLength > MAX_VIDEO_FILE_SIZE_BYTES
    ) {
      return problemJson({
        status: 400,
        code: "ERR-4001",
        title: "File Exceeds Maximum Size",
        detail: `Upload exceeds the 100 MB (${MAX_VIDEO_FILE_SIZE_BYTES} bytes) ceiling.`,
        instance,
      });
    }
  }

  const arrayBuffer = await request.arrayBuffer().catch(() => null);
  if (!arrayBuffer || arrayBuffer.byteLength === 0) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Empty Media Upload",
      detail: "Upload request body must contain media bytes.",
      instance,
    });
  }

  if (arrayBuffer.byteLength > MAX_VIDEO_FILE_SIZE_BYTES) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "File Exceeds Maximum Size",
      detail: `Upload exceeds the 100 MB (${MAX_VIDEO_FILE_SIZE_BYTES} bytes) ceiling.`,
      instance,
    });
  }

  const workspace = await withTenantRls(auth.tenantId, (tx) =>
    tx.workspace.findUnique({
      where: { id: auth.tenantId },
      select: { storageUsedBytes: true, storageQuotaBytes: true },
    })
  );

  if (
    workspace &&
    workspace.storageUsedBytes + arrayBuffer.byteLength >
      workspace.storageQuotaBytes
  ) {
    return problemJson({
      status: 413,
      code: "ERR-4130",
      title: "Workspace Storage Quota Exceeded",
      detail: "This upload exceeds the workspace storage quota.",
      instance,
    });
  }

  const filePath = resolveSafeLocalFilePath(safeKey);
  if (!filePath) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Media Path",
      detail: "Storage key resolved outside the local media directory.",
      instance,
    });
  }

  try {
    await fs.mkdir(getLocalMediaDirectory(), { recursive: true });
    await fs.writeFile(filePath, Buffer.from(arrayBuffer));

    return NextResponse.json(
      {
        uploaded: true,
        storageKey: safeKey,
        fileSizeBytes: arrayBuffer.byteLength,
        publicUrl: `/api/v1/media/local/${safeKey}`,
      },
      {
        status: 200,
        headers: { "X-Tenant-ID": auth.tenantId },
      }
    );
  } catch {
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Local Media Upload Failed",
      detail: "Unable to save the uploaded media file right now.",
      instance,
    });
  }
}
