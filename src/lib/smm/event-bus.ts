import crypto from "node:crypto";
import { withTenantRls } from "@/lib/prisma";

export type SmmEventType =
  | "smm.trend.detected.v1"
  | "smm.hashtag.trending.v1"
  | "smm.recommendation.created.v1"
  | "smm.post.scheduled.v1"
  | "smm.post.published.v1"
  | "smm.post.publish_failed.v1"
  | "smm.metrics.synced.v1"
  | "smm.video.generated.v1"
  | "smm.account.connected.v1"
  | "smm.account.disconnected.v1"
  | "smm.account.expired.v1";

export const SMM_EVENT_SUBSCRIPTION_MATRIX: Record<
  SmmEventType,
  { producer: "smm"; consumers: string[]; sideEffect: string }
> = {
  "smm.trend.detected.v1": {
    producer: "smm",
    consumers: ["ai_studio", "campaign_planner"],
    sideEffect:
      "Surfaces new rising trend signal for AI Post Studio script generation.",
  },
  "smm.hashtag.trending.v1": {
    producer: "smm",
    consumers: ["hashtag_radar", "ai_studio"],
    sideEffect:
      "Updates velocity leaderboard and co-occurrence hashtag pack suggestions.",
  },
  "smm.recommendation.created.v1": {
    producer: "smm",
    consumers: ["hitl_review_queue", "calendar"],
    sideEffect:
      "Adds AI-generated vertical video script + Higgsfield prompt to human review queue.",
  },
  "smm.post.scheduled.v1": {
    producer: "smm",
    consumers: ["calendar", "assisted_publish_kit"],
    sideEffect:
      "Reserves publishing slot on workspace calendar and prepares publish kit.",
  },
  "smm.post.published.v1": {
    producer: "smm",
    consumers: ["post_activity", "msbp_crm"],
    sideEffect:
      "Records published post URL and begins performance tracking snapshots.",
  },
  "smm.post.publish_failed.v1": {
    producer: "smm",
    consumers: ["calendar", "workspace_alerts"],
    sideEffect:
      "Surfaces direct publishing failure and prompts retry or Assisted Manual fallback.",
  },
  "smm.metrics.synced.v1": {
    producer: "smm",
    consumers: ["post_activity", "hashtag_radar"],
    sideEffect:
      "Refreshes engagement analytics and recalculates workspace hashtag performance.",
  },
  "smm.video.generated.v1": {
    producer: "smm",
    consumers: ["media_library", "calendar"],
    sideEffect:
      "Attaches rendered 9:16 vertical video asset from Phase 3 generator to media library.",
  },
  "smm.account.connected.v1": {
    producer: "smm",
    consumers: ["settings", "calendar", "post_activity"],
    sideEffect:
      "Enables direct publishing and automated metric syncing for the connected platform.",
  },
  "smm.account.disconnected.v1": {
    producer: "smm",
    consumers: ["settings", "calendar"],
    sideEffect:
      "Revokes workspace social connection and falls back future posts to Assisted Manual.",
  },
  "smm.account.expired.v1": {
    producer: "smm",
    consumers: ["settings", "workspace_alerts"],
    sideEffect:
      "Flags OAuth token expiration so a Workspace Admin can re-authorize the platform.",
  },
};

/**
 * Persists an AsyncAPI v3 SmmDomainEvent outbox record inside the active
 * tenant's PostgreSQL 16 RLS transaction.
 */
export async function publishSmmEvent(params: {
  tenantId: string;
  eventType: SmmEventType;
  payload: Record<string, unknown>;
  correlationId?: string;
}): Promise<void> {
  const eventId = `evt_${crypto
    .randomUUID()
    .replace(/-/g, "")
    .slice(0, 24)
    .toUpperCase()}`;
  const correlationId =
    params.correlationId ?? `req-${crypto.randomUUID().slice(0, 12)}`;
  const matrixEntry = SMM_EVENT_SUBSCRIPTION_MATRIX[params.eventType];
  const consumers = matrixEntry?.consumers ?? [];

  await withTenantRls(params.tenantId, async (tx) => {
    await tx.smmDomainEvent.create({
      data: {
        eventId,
        eventType: params.eventType,
        specVersion: "3.0.0",
        tenantId: params.tenantId,
        correlationId,
        sourceModule: "smm",
        consumersJson: JSON.stringify(consumers),
        payloadJson: JSON.stringify(params.payload),
        status: "delivered",
      },
    });
  });
}
