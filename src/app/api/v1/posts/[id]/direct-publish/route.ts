import { NextRequest, NextResponse } from "next/server";
import { handleIdempotency, problemJson } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { dispatchDirectPublishForPost } from "@/lib/smm/social/publish-dispatcher";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/posts/${id}/direct-publish`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  try {
    return await handleIdempotency(
      request,
      auth.tenantId,
      async () => {
        const result = await dispatchDirectPublishForPost({
          tenantId: auth.tenantId,
          postId: id,
          trigger: "manual_now",
        });

        if (!result.ok) {
          const titleMap: Record<string, string> = {
            "ERR-4040": "Scheduled Post Not Found",
            "ERR-4090": "Post Already Publishing or Published",
            "ERR-4091": "Post Already Delivered to TikTok Inbox",
            "ERR-4092": "Social Account Not Connected",
            "ERR-4011": "Social Account Authorization Expired",
            "ERR-4221": "Media Not Eligible for Direct Publishing",
            "ERR-4222": "Direct Publish Rejected by Platform",
            "ERR-5030": "Temporary Platform Error — Retry Scheduled",
          };

          return {
            status: result.status,
            body: {
              type: `https://smm.msbp.local/errors/${(result.code ?? "ERR-5000").toLowerCase()}`,
              title: titleMap[result.code ?? ""] ?? "Direct Publish Failed",
              status: result.status,
              detail: result.detail,
              instance,
              code: result.code ?? "ERR-5000",
              postStatus: result.postStatus ?? null,
            },
          };
        }

        return {
          status: result.status,
          body: {
            published: result.postStatus === "published",
            postId: id,
            postStatus: result.postStatus,
            publishedCapability: result.publishedCapability ?? null,
            externalPostId: result.externalPostId ?? null,
            externalPostUrl: result.externalPostUrl ?? null,
            detail: result.detail,
          },
        };
      },
      { postId: id, action: "direct_publish" }
    );
  } catch {
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Direct Publish Error",
      detail: "Unable to dispatch direct publish right now.",
      instance,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
