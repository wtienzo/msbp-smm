"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart3,
  CalendarDays,
  ChevronsUpDown,
  Flame,
  FolderKanban,
  LayoutGrid,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  Sparkles,
  Video,
  X,
} from "lucide-react";
import type { SmmRole } from "@/lib/smm/auth";

export interface SmmShellContext {
  user: {
    name: string;
    role: SmmRole;
  };
  workspace: {
    id: string;
    name: string;
    slug: string;
    brandVoice: string;
    timezone: string;
    status: string;
  };
  workspaces: Array<{
    id: string;
    name: string;
    slug: string;
    role: SmmRole;
  }>;
}

interface SmmShellProps {
  context: SmmShellContext | null;
  children: React.ReactNode;
}

const ROLE_LABELS: Record<string, string> = {
  workspace_admin: "Workspace Admin",
  marketer: "Marketer",
  viewer: "Viewer",
};

const NAV_ITEMS = [
  { href: "/", label: "Overview", icon: LayoutGrid },
  { href: "/trends", label: "Trend Radar", icon: Flame },
  { href: "/studio", label: "AI Post Studio", icon: Sparkles },
  { href: "/campaigns", label: "Campaigns", icon: FolderKanban },
  { href: "/calendar", label: "Calendar", icon: CalendarDays },
  { href: "/activity", label: "Post Activity", icon: BarChart3 },
  { href: "/settings", label: "Settings", icon: Settings },
] as const;

export function SmmShell({ context, children }: SmmShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    if (!mobileOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMobileOpen(false);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileOpen]);

  if (!context || pathname === "/login") {
    return <>{children}</>;
  }

  const { user, workspace, workspaces } = context;
  const switcherOptions = workspaces.some((ws) => ws.id === workspace.id)
    ? workspaces
    : [
        {
          id: workspace.id,
          name: workspace.name,
          slug: workspace.slug,
          role: user.role,
        },
        ...workspaces,
      ];

  const canSwitchWorkspace = switcherOptions.length > 1;

  async function handleWorkspaceSwitch(nextWorkspaceId: string) {
    if (nextWorkspaceId === workspace.id || !canSwitchWorkspace) return;
    setSwitching(true);
    setSwitchError(null);
    try {
      const res = await fetch("/api/v1/workspaces/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: nextWorkspaceId }),
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          detail?: string;
        };
        setSwitchError(
          body.detail ?? "Unable to switch workspace right now."
        );
        return;
      }

      setMobileOpen(false);
      router.refresh();
    } catch {
      setSwitchError("Unable to switch workspace right now.");
    } finally {
      setSwitching(false);
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await fetch("/api/v1/auth/logout", { method: "POST" });
      router.push("/login");
      router.refresh();
    } finally {
      setSigningOut(false);
    }
  }

  const isActive = (href: string) => {
    if (href === "/") return pathname === "/";
    return pathname === href || pathname.startsWith(`${href}/`);
  };

  const navLinkClass = (active: boolean) =>
    `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
      active
        ? "bg-[var(--surface)] text-[var(--ink)] shadow-2xs ring-1 ring-[var(--border)]"
        : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink)]"
    }`;

  function renderSidebarBody(instance: "desktop" | "mobile") {
    const switcherId = `workspace-switcher-${instance}`;
    return (
      <div className="flex h-full flex-col">
        {/* Brand */}
        <div className="flex items-center justify-between px-4 pt-5 pb-3">
          <Link
            href="/"
            prefetch={false}
            className="flex items-center gap-2.5 rounded-lg"
            onClick={() => setMobileOpen(false)}
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent)] text-white">
              <Video className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="leading-tight">
              <div className="text-[15px] font-semibold tracking-tight text-[var(--ink)]">
                MSBP Social
              </div>
              <div className="text-[11px] font-medium text-[var(--ink-muted)]">
                Vertical Video Studio
              </div>
            </div>
          </Link>
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
            className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] lg:hidden"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Multi-Workspace Switcher */}
        <div className="px-3 pb-4">
          <label
            htmlFor={switcherId}
            className="mb-1 block px-1 text-xs font-medium text-[var(--ink-muted)]"
          >
            Active workspace
          </label>
          <div className="relative">
            <select
              id={switcherId}
              aria-label="Active workspace"
              value={workspace.id}
              disabled={switching || !canSwitchWorkspace}
              title={
                canSwitchWorkspace
                  ? "Switch active workspace"
                  : "Create or join another workspace in Settings to switch"
              }
              onChange={(e) => handleWorkspaceSwitch(e.target.value)}
              className="w-full appearance-none rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] py-2 pl-3 pr-8 text-xs font-semibold text-[var(--ink)] shadow-2xs transition-colors focus:border-[var(--accent)] disabled:cursor-default disabled:opacity-90"
            >
              {switcherOptions.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
            </select>
            <ChevronsUpDown
              className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]"
              aria-hidden="true"
            />
          </div>
          <div className="mt-1.5 flex items-center justify-between px-1 text-[11px] text-[var(--ink-muted)]">
            <span>
              Voice:{" "}
              <strong className="font-medium text-[var(--ink-secondary)]">
                {workspace.brandVoice}
              </strong>
            </span>
            <span className="font-mono text-[10px] text-[var(--accent)]">
              {workspace.slug}
            </span>
          </div>
          {switchError && (
            <p
              role="alert"
              className="mt-1.5 rounded-md border border-[#f8c6c2] bg-[#feeceb] px-2 py-1 text-[11px] text-[#b42318]"
            >
              {switchError}
            </p>
          )}
        </div>

        {/* Navigation */}
        <nav
          aria-label="Primary navigation"
          className="flex-1 overflow-y-auto px-3 py-1"
        >
          <ul className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = isActive(item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    prefetch={false}
                    onClick={() => setMobileOpen(false)}
                    aria-current={active ? "page" : undefined}
                    className={navLinkClass(active)}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        active
                          ? "text-[var(--accent)]"
                          : "text-[var(--ink-muted)]"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="truncate">{item.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        {/* Footer Session & Sign Out */}
        <div className="border-t border-[var(--border)] px-3 py-3 text-[11px] text-[var(--ink-muted)] space-y-2.5">
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5 space-y-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 truncate text-xs font-semibold text-[var(--ink)]">
                <ShieldCheck
                  className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                  aria-hidden="true"
                />
                <span className="truncate">{user.name}</span>
              </div>
              <div className="mt-0.5 truncate text-[11px] text-[var(--ink-secondary)]">
                {ROLE_LABELS[user.role] ?? user.role}
              </div>
            </div>
            <button
              type="button"
              onClick={handleSignOut}
              disabled={signingOut}
              className="flex w-full items-center justify-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-hover)] cursor-pointer disabled:opacity-50"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              {signingOut ? "Signing out..." : "Sign out"}
            </button>
          </div>
          <div className="flex items-center justify-between px-1">
            <span>Workspace isolated</span>
            <span className="font-mono text-[10px] text-[var(--accent)]">
              {switcherOptions.length}{" "}
              {switcherOptions.length === 1 ? "workspace" : "workspaces"}
            </span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-[var(--canvas)]">
      <aside className="no-print hidden w-[268px] shrink-0 border-r border-[var(--border)] bg-[var(--surface-subtle)] lg:sticky lg:top-0 lg:block lg:h-screen">
        {renderSidebarBody("desktop")}
      </aside>

      {mobileOpen && (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div
            aria-hidden="true"
            className="fixed inset-0 bg-black/30 backdrop-blur-[1px]"
            onClick={() => setMobileOpen(false)}
          />
          <aside
            id="mobile-navigation-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Workspace navigation"
            className="relative z-10 w-[272px] max-w-[85vw] border-r border-[var(--border)] bg-[var(--surface-subtle)] shadow-xl"
          >
            {renderSidebarBody("mobile")}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-30 flex items-center justify-between border-b border-[var(--border)] bg-[var(--canvas)]/95 px-4 py-3 backdrop-blur-sm lg:hidden">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              aria-label="Open navigation"
              aria-expanded={mobileOpen}
              aria-controls="mobile-navigation-drawer"
              onClick={() => setMobileOpen(true)}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] p-1.5 text-[var(--ink)]"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            <span className="truncate text-sm font-semibold text-[var(--ink)]">
              {workspace.name}
            </span>
          </div>
          <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent)]">
            {ROLE_LABELS[user.role] ?? user.role}
          </span>
        </header>

        <main className="mx-auto w-full max-w-[1260px] flex-1 px-4 py-7 sm:px-6 lg:px-10 lg:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
