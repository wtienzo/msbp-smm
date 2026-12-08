import type { Metadata } from "next";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import { SmmShell, type SmmShellContext } from "@/components/shell/SmmShell";
import { getSession } from "@/lib/smm/auth";
import { getWorkspaceContext } from "@/lib/smm/workspace-context";
import "./globals.css";

const plusJakarta = Plus_Jakarta_Sans({
  variable: "--font-jakarta",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: {
    default: "MSBP Social Media Manager",
    template: "%s | MSBP Social",
  },
  description:
    "Tenant-isolated short-form vertical video marketing platform for YouTube Shorts, TikTok, and Instagram Reels.",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const session = await getSession();
  let context: SmmShellContext | null = null;

  if (session) {
    try {
      const fullContext = await getWorkspaceContext();
      // Serialize only minimal UI fields across the RSC -> Client boundary
      // (never forward raw session claims such as sid, sub, iat, exp, or authorized_tenants).
      context = {
        user: {
          name: fullContext.user.name,
          role: fullContext.user.role,
        },
        workspace: {
          id: fullContext.workspace.id,
          name: fullContext.workspace.name,
          slug: fullContext.workspace.slug,
          brandVoice: fullContext.workspace.brandVoice,
          timezone: fullContext.workspace.timezone,
          status: fullContext.workspace.status,
        },
        workspaces: fullContext.workspaces.map((ws) => ({
          id: ws.id,
          name: ws.name,
          slug: ws.slug,
          role: ws.role,
        })),
      };
    } catch {
      // Unauthenticated or revoked session: skip shell here so /login never loops.
      // Protected page components still call getWorkspaceContext() directly and redirect.
      context = null;
    }
  }

  return (
    <html
      lang="en"
      className={`${plusJakarta.variable} ${jetbrainsMono.variable} h-full`}
    >
      <body className="min-h-full">
        <SmmShell context={context}>{children}</SmmShell>
      </body>
    </html>
  );
}
