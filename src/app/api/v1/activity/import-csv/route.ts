import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit, problemJson } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { importSmmMetricsCsv, MAX_CSV_BYTES } from "@/lib/smm/analytics";

const INSTANCE = "/api/v1/activity/import-csv";

const jsonImportSchema = z
  .object({
    csvText: z.string().optional(),
    csv: z.string().optional(),
  })
  .refine(
    (data) =>
      typeof data.csvText === "string" || typeof data.csv === "string",
    {
      message: "Provide csvText (or csv) containing CSV metrics content.",
      path: ["csvText"],
    }
  );

export async function POST(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance: INSTANCE,
  });
  if (!auth.ok) return auth.response;

  const rate = checkRateLimit({
    key: `activity-import-csv:${auth.tenantId}`,
    maxRequests: 20,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    return problemJson({
      status: 429,
      code: "ERR-4290",
      title: "Too Many CSV Import Requests",
      detail:
        "CSV import rate limit reached for this workspace. Please wait and try again.",
      instance: INSTANCE,
      headers: { "Retry-After": String(rate.retryAfterSeconds) },
    });
  }

  const declaredLength = Number.parseInt(
    request.headers.get("content-length") ?? "",
    10
  );
  if (Number.isFinite(declaredLength) && declaredLength > MAX_CSV_BYTES * 2) {
    return problemJson({
      status: 413,
      code: "ERR-4130",
      title: "CSV Payload Too Large",
      detail: "CSV uploads must not exceed 1 MB.",
      instance: INSTANCE,
    });
  }

  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  let csvText = "";

  try {
    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const fileEntry = formData.get("file");
      const textEntry = formData.get("csvText") ?? formData.get("csv");

      if (fileEntry && typeof fileEntry !== "string") {
        if (fileEntry.size > MAX_CSV_BYTES) {
          return problemJson({
            status: 413,
            code: "ERR-4130",
            title: "CSV File Too Large",
            detail: "CSV files must not exceed 1 MB.",
            instance: INSTANCE,
          });
        }
        csvText = await fileEntry.text();
      } else if (typeof textEntry === "string") {
        csvText = textEntry;
      } else {
        return problemJson({
          status: 400,
          code: "ERR-4001",
          title: "Missing CSV File",
          detail: "Upload a CSV file field named 'file' or text field 'csvText'.",
          instance: INSTANCE,
        });
      }
    } else if (
      contentType.includes("text/csv") ||
      contentType.includes("text/plain")
    ) {
      csvText = await request.text();
    } else {
      const body = await request.json().catch(() => null);
      const parsed = jsonImportSchema.safeParse(body);
      if (!parsed.success) {
        return problemJson({
          status: 400,
          code: "ERR-4001",
          title: "Invalid CSV Import Payload",
          detail:
            "Provide JSON with a 'csvText' string, raw text/csv body, or multipart/form-data file.",
          instance: INSTANCE,
          validationErrors: parsed.error.issues.map((issue) => ({
            field: issue.path.join("."),
            reason: issue.message,
          })),
        });
      }
      csvText = parsed.data.csvText ?? parsed.data.csv ?? "";
    }
  } catch {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Unreadable CSV Request",
      detail: "Unable to read the uploaded CSV payload.",
      instance: INSTANCE,
    });
  }

  if (Buffer.byteLength(csvText, "utf8") > MAX_CSV_BYTES) {
    return problemJson({
      status: 413,
      code: "ERR-4130",
      title: "CSV Payload Too Large",
      detail: "CSV uploads must not exceed 1 MB.",
      instance: INSTANCE,
    });
  }

  if (!csvText.trim()) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Empty CSV Payload",
      detail: "Provide non-empty CSV content with headers and metric rows.",
      instance: INSTANCE,
    });
  }

  try {
    const result = await importSmmMetricsCsv(auth.tenantId, csvText);

    return NextResponse.json(
      {
        importedCount: result.importedCount,
        errors: result.errors,
        snapshots: result.snapshots,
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
      title: "CSV Import Failed",
      detail: "Unable to import post metric snapshots right now.",
      instance: INSTANCE,
    });
  }
}
