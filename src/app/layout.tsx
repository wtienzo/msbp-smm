import type { Metadata } from "next";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import { SmmShell } from "@/components/shell/SmmShell";
import { getSession } from "@/lib/smm/auth";
import {
  getWorkspaceContext,
  type WorkspaceShellContext,
} from "@/lib/smm/workspace-context";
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
  let context: WorkspaceShellContext | null = null;

  if (session) {
    try {
      context = await getWorkspaceContext();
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
