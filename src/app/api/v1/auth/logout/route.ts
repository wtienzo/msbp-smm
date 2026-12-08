import { NextRequest, NextResponse } from "next/server";
import { clearSessionCookie } from "@/lib/smm/auth";

export async function POST(request: NextRequest) {
  const res = NextResponse.json({ logged_out: true });
  clearSessionCookie(res, request);
  return res;
}
