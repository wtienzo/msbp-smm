import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import { problemJson, safeJsonParse } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { publishSmmEvent } from "@/lib/smm/event-bus";
import {
  type AvailableInstagramAccount,
  isSmmPlatform,
  listWorkspaceSocialAccounts,
} from "@/lib/smm/social/oauth-providers";

const patchAccountSchema = z.object({
  defaultPrivacy: z.enum(["private", "unlisted", "public"]).optional(),
  selectedIgAccountId: z.string().trim().min(1).max(120).optional(),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ platform: string }> }
) {
  const { platform } = await context.params;
  const instance = `/api/v1/social/accounts/${platform}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin"],
    instance,
  });
  if (!auth.ok) return auth.response;

  if (!isSmmPlatform(platform)) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Unsupported Social Platform",
      detail: "Platform must be youtube_shorts, instagram_reels, or tiktok.",
      instance,
    });
  }

  const body = await request.json().catch(() => null);
  const parsed = patchAccountSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Account Settings Payload",
      detail: "Provide valid social account settings to update.",
      instance,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  try {
    const updated = await withTenantRls(auth.tenantId, async (tx) => {
      const existing = await tx.socialAccountConnection.findUnique({
        where: {
          tenantId_platform: { tenantId: auth.tenantId, platform },
        },
      });

      if (!existing || existing.status === "disconnected") {
        return { error: "not_connected" as const };
      }

      const metadata = safeJsonParse<Record<string, unknown>>(
        existing.accountMetadataJson,
        {}
      );
      let nextHandle = existing.accountHandle;
      let nextExternalId = existing.externalAccountId;

      if (platform === "youtube_shorts" && parsed.data.defaultPrivacy) {
        metadata.defaultPrivacy = parsed.data.defaultPrivacy;
      }

      if (platform === "instagram_reels" && parsed.data.selectedIgAccountId) {
        const available = Array.isArray(metadata.availableAccounts)
          ? (metadata.availableAccounts as AvailableInstagramAccount[])
          : [];
        const match = available.find(
          (acc) => acc.id === parsed.data.selectedIgAccountId
        );
        if (!match) {
          return { error: "invalid_ig_account" as const };
        }
        nextExternalId = match.id;
        nextHandle = match.handle;
      }

      await tx.socialAccountConnection.update({
        where: { id: existing.id },
        data: {
          accountHandle: nextHandle,
          externalAccountId: nextExternalId,
          accountMetadataJson: JSON.stringify(metadata),
        },
      });

      return { error: null };
    });

    if (updated.error === "not_connected") {
      return problemJson({
        status: 404,
        code: "ERR-4040",
        title: "Social Account Not Connected",
        detail: "Connect this social account before updating its settings.",
        instance,
      });
    }

    if (updated.error === "invalid_ig_account") {
      return problemJson({
        status: 400,
        code: "ERR-4001",
        title: "Unknown Instagram Business Account",
        detail:
          "Selected Instagram account is not in the authorized accounts list for this workspace.",
        instance,
      });
    }

    const accounts = await listWorkspaceSocialAccounts(auth.tenantId);
    const account = accounts.find((a) => a.platform === platform);
    return NextResponse.json(
      { account },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Unable to Update Social Account Settings",
      detail: "Failed to save social account preferences.",
      instance,
    });
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ platform: string }> }
) {
  const { platform } = await context.params;
  const instance = `/api/v1/social/accounts/${platform}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin"],
    instance,
  });
  if (!auth.ok) return auth.response;

  if (!isSmmPlatform(platform)) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Unsupported Social Platform",
      detail: "Platform must be youtube_shorts, instagram_reels, or tiktok.",
      instance,
    });
  }

  try {
    await withTenantRls(auth.tenantId, async (tx) => {
      await tx.socialAccountConnection.updateMany({
        where: { tenantId: auth.tenantId, platform },
        data: {
          status: "disconnected",
          publishCapability: "none",
          accountHandle: "",
          externalAccountId: "",
          scopesJson: "[]",
          encryptedTokens: "",
          accountMetadataJson: "{}",
          tokenExpiresAt: null,
          lastError: null,
        },
      });

      await publishSmmEvent({
        tenantId: auth.tenantId,
        eventType: "smm.account.disconnected.v1",
        payload: {
          platform,
          disconnectedByUserId: auth.session.sub,
        },
      });
    });

    const accounts = await listWorkspaceSocialAccounts(auth.tenantId);
    const account = accounts.find((a) => a.platform === platform);
    return NextResponse.json(
      { disconnected: true, account },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Unable to Disconnect Social Account",
      detail: "Failed to disconnect this social account right now.",
      instance,
    });
  }
}
