import { AsyncLocalStorage } from "node:async_hooks";
import { Prisma, PrismaClient } from "@prisma/client";

type RlsStore =
  | { mode: "tenant"; tenantId: string; tx: Prisma.TransactionClient }
  | { mode: "cron_admin"; tx: Prisma.TransactionClient };

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
  rlsStore: AsyncLocalStorage<RlsStore> | undefined;
};

const basePrisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });

const rlsStore = globalForPrisma.rlsStore ?? new AsyncLocalStorage<RlsStore>();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = basePrisma;
  globalForPrisma.rlsStore = rlsStore;
}

const TENANT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * Context-aware Prisma client proxy.
 * Inside `withTenantRls()` or `withCronAdminRls()`, model queries transparently
 * run on the active PostgreSQL transaction where `SET LOCAL app.tenant_id` (or
 * `SET LOCAL app.cron_admin`) is bound.
 */
export const prisma: PrismaClient = new Proxy(basePrisma, {
  get(target, prop, receiver) {
    if (
      prop === "$transaction" ||
      prop === "$connect" ||
      prop === "$disconnect" ||
      prop === "$on" ||
      prop === "$extends" ||
      prop === "$use"
    ) {
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    }

    const active = rlsStore.getStore();
    if (active && prop in active.tx) {
      const value = Reflect.get(active.tx, prop, active.tx);
      return typeof value === "function" ? value.bind(active.tx) : value;
    }

    const value = Reflect.get(target, prop, receiver);
    return typeof value === "function" ? value.bind(target) : value;
  },
});

/**
 * Runs a Prisma interactive transaction scoped to a single workspace via PostgreSQL
 * `SET LOCAL app.tenant_id` (`set_config('app.tenant_id', tenantId, true)`).
 * Safe for Neon PostgreSQL 16 PgBouncer transaction-mode connection pooling.
 */
export async function withTenantRls<T>(
  tenantId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  if (!tenantId || !TENANT_ID_PATTERN.test(tenantId)) {
    throw new Error("Invalid tenantId for PostgreSQL RLS transaction scoping");
  }

  const active = rlsStore.getStore();
  if (active?.mode === "tenant" && active.tenantId === tenantId) {
    return fn(active.tx);
  }

  return basePrisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return rlsStore.run({ mode: "tenant", tenantId, tx }, () => fn(tx));
    },
    { maxWait: 5000, timeout: 15000 }
  );
}

/**
 * Runs a Prisma interactive transaction with `SET LOCAL app.cron_admin = 'true'`
 * strictly for CRON_SECRET-authenticated scheduled background jobs that iterate
 * across active workspaces.
 */
export async function withCronAdminRls<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  const active = rlsStore.getStore();
  if (active?.mode === "cron_admin") {
    return fn(active.tx);
  }

  return basePrisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.cron_admin', 'true', true)`;
      return rlsStore.run({ mode: "cron_admin", tx }, () => fn(tx));
    },
    { maxWait: 5000, timeout: 15000 }
  );
}

function isUndefinedFunctionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: string; meta?: { code?: string }; message?: string };
  return (
    err.meta?.code === "42883" ||
    (typeof err.message === "string" && err.message.includes("42883"))
  );
}

/**
 * Resolves tenant IDs for an active user email during login before app.tenant_id is known.
 * Uses the SECURITY DEFINER helper when RLS is installed, with safe fallback on un-RLS'd dev DBs.
 */
export async function resolveLoginTenantIds(email: string): Promise<string[]> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return [];

  try {
    const rows = await basePrisma.$queryRaw<Array<{ tenant_id: string }>>`
      SELECT tenant_id FROM public.smm_resolve_login_tenant(${normalized})
    `;
    return rows.map((r) => r.tenant_id).filter(Boolean);
  } catch (error) {
    if (!isUndefinedFunctionError(error)) {
      throw error;
    }
    const users = await basePrisma.workspaceUser.findMany({
      where: { email: normalized, isActive: true },
      select: { tenantId: true },
    });
    return Array.from(new Set(users.map((u) => u.tenantId)));
  }
}
