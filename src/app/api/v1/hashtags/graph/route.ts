import { NextRequest, NextResponse } from "next/server";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { getHashtagGraph } from "@/lib/smm/hashtag-graph";

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    instance: "/api/v1/hashtags/graph",
  });
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const categoryId = searchParams.get("categoryId")?.trim() || undefined;

  const graph = await getHashtagGraph(auth.tenantId, categoryId);

  return NextResponse.json(
    {
      nodes: graph.nodes,
      edges: graph.edges,
      meta: {
        nodeCount: graph.nodes.length,
        edgeCount: graph.edges.length,
        categoryId: categoryId ?? null,
      },
    },
    {
      headers: { "X-Tenant-ID": auth.tenantId },
    }
  );
}
