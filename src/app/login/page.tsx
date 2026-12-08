import type { Metadata } from "next";
import {
  LoginFormClient,
  type DemoAccountOption,
} from "@/components/auth/LoginFormClient";
import { isDemoModeEnabled } from "@/lib/smm/auth";
import { sanitizeNextPath } from "@/lib/smm/route-access";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign in — MSBP Social Media Manager",
  description:
    "Sign in to your isolated MSBP Social Media Manager workspace.",
};

const DEMO_ACCOUNTS: DemoAccountOption[] = [
  {
    label: "Workspace Admin",
    email: "admin@msbp-smm.io",
    password: "SmmDemo2026!",
    roleNote: "Full workspace configuration, teammates, and publishing controls",
  },
  {
    label: "Marketer",
    email: "marketer@msbp-smm.io",
    password: "SmmDemo2026!",
    roleNote: "Trend radar, AI Post Studio, campaigns, and scheduling",
  },
];

export default async function LoginPage(props: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const sp = await props.searchParams;
  const rawNext = Array.isArray(sp.next) ? sp.next[0] : sp.next;
  const nextPath = sanitizeNextPath(rawNext);
  const showDemoAccounts = isDemoModeEnabled();

  return (
    <main className="min-h-screen bg-[#f8faf9] px-4 py-12 text-[#111827] flex items-center justify-center">
      <LoginFormClient
        demoAccounts={showDemoAccounts ? DEMO_ACCOUNTS : null}
        nextPath={nextPath}
      />
    </main>
  );
}
