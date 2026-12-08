"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, ShieldCheck, Video } from "lucide-react";

export interface DemoAccountOption {
  label: string;
  email: string;
  password: string;
  roleNote: string;
}

interface WorkspaceOption {
  id: string;
  slug: string;
  name: string;
}

interface LoginFormClientProps {
  demoAccounts: DemoAccountOption[] | null;
  nextPath: string;
}

export function LoginFormClient({
  demoAccounts,
  nextPath,
}: LoginFormClientProps) {
  const router = useRouter();
  const defaultDemo = demoAccounts?.[0] ?? null;

  const [email, setEmail] = useState(defaultDemo?.email ?? "");
  const [password, setPassword] = useState(defaultDemo?.password ?? "");
  const [workspaceOptions, setWorkspaceOptions] = useState<
    WorkspaceOption[] | null
  >(null);
  const [selectedSlug, setSelectedSlug] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submitLogin(workspaceSlug?: string) {
    setLoading(true);
    setError(null);
    try {
      const payload: {
        email: string;
        password: string;
        workspaceSlug?: string;
      } = { email, password };
      if (workspaceSlug) {
        payload.workspaceSlug = workspaceSlug;
      }

      const res = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await res.json()) as {
        detail?: string;
        requiresWorkspaceSelection?: boolean;
        workspaces?: WorkspaceOption[];
      };

      if (!res.ok) {
        throw new Error(
          data.detail ?? "Sign in failed. Check your credentials and try again."
        );
      }

      if (data.requiresWorkspaceSelection && data.workspaces?.length) {
        setWorkspaceOptions(data.workspaces);
        setSelectedSlug(data.workspaces[0].slug);
        setLoading(false);
        return;
      }

      router.push(nextPath);
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to sign in right now."
      );
      setLoading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await submitLogin(workspaceOptions ? selectedSlug : undefined);
  }

  return (
    <div className="w-full max-w-md">
      <div className="rounded-2xl border border-[#e5e7eb] bg-white p-8 shadow-sm space-y-6">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#047857] text-white">
            <Video className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-[#111827]">
              Sign in to MSBP Social Media Manager
            </h1>
            <p className="text-xs text-[#4b5563]">
              Tenant-isolated workspace access for vertical video marketing
            </p>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-[#f8c6c2] bg-[#feeceb] px-3.5 py-2.5 text-xs text-[#b42318]"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {!workspaceOptions ? (
            <>
              <div>
                <label
                  htmlFor="login-email"
                  className="mb-1.5 block text-xs font-medium text-[#374151]"
                >
                  Work email
                </label>
                <input
                  id="login-email"
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="you@yourbusiness.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-lg border border-[#d1d5db] bg-white px-3.5 py-2.5 text-sm text-[#111827] placeholder:text-[#9ca3af] transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#047857]"
                />
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="mb-1.5 block text-xs font-medium text-[#374151]"
                >
                  Password
                </label>
                <input
                  id="login-password"
                  name="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-[#d1d5db] bg-white px-3.5 py-2.5 text-sm text-[#111827] placeholder:text-[#9ca3af] transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#047857]"
                />
              </div>
            </>
          ) : (
            <fieldset className="space-y-2.5">
              <legend className="text-xs font-medium text-[#374151]">
                Choose a workspace to open
              </legend>
              <div className="space-y-2">
                {workspaceOptions.map((ws) => (
                  <label
                    key={ws.id}
                    className={`flex items-center gap-3 rounded-lg border p-3 cursor-pointer transition-colors motion-reduce:transition-none ${
                      selectedSlug === ws.slug
                        ? "border-[#047857] bg-[#ecfdf5]"
                        : "border-[#e5e7eb] bg-white hover:border-[#9ca3af]"
                    }`}
                  >
                    <input
                      type="radio"
                      name="workspaceSlug"
                      value={ws.slug}
                      checked={selectedSlug === ws.slug}
                      onChange={() => setSelectedSlug(ws.slug)}
                      className="h-4 w-4 accent-[#047857] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#047857]"
                    />
                    <Building2
                      className="h-4 w-4 text-[#047857]"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-[#111827] truncate">
                        {ws.name}
                      </div>
                      <div className="text-xs text-[#6b7280] font-mono">
                        {ws.slug}
                      </div>
                    </div>
                  </label>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  setWorkspaceOptions(null);
                  setSelectedSlug("");
                  setError(null);
                }}
                className="text-xs font-medium text-[#047857] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#047857] rounded"
              >
                Use a different account
              </button>
            </fieldset>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg bg-[#047857] px-4 py-2.5 text-sm font-medium text-white transition-colors motion-reduce:transition-none hover:bg-[#065f46] disabled:opacity-60 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#047857]"
          >
            {loading
              ? "Signing in..."
              : workspaceOptions
                ? "Continue to workspace"
                : "Sign in"}
          </button>
        </form>

        {demoAccounts && demoAccounts.length > 0 && !workspaceOptions && (
          <div
            data-testid="demo-accounts-panel"
            className="border-t border-[#e5e7eb] pt-5 space-y-2.5"
          >
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#4b5563]">
              <ShieldCheck
                className="h-3.5 w-3.5 text-[#047857]"
                aria-hidden="true"
              />
              Demo accounts (non-production mode)
            </div>
            <div className="space-y-2">
              {demoAccounts.map((acct) => (
                <button
                  key={acct.email}
                  type="button"
                  onClick={() => {
                    setEmail(acct.email);
                    setPassword(acct.password);
                  }}
                  className={`w-full rounded-lg border p-2.5 text-left transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#047857] ${
                    email === acct.email
                      ? "border-[#047857] bg-[#ecfdf5]"
                      : "border-[#e5e7eb] bg-[#f9fafb] hover:border-[#9ca3af]"
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-semibold text-[#111827]">
                    <span>{acct.label}</span>
                    <span className="font-mono font-normal text-[#6b7280]">
                      {acct.email}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#4b5563]">
                    {acct.roleNote}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
