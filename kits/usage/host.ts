import { isAbsolute, join } from "node:path";
import { HostCommandError, type WorkerHostExtension, type WorkerHostExtensionContext } from "tau/host";
import { applyPrices, priceEntries, summarize, type BackendScan, type OutsideLogs, type RowPrice, type UsageScan } from "./aggregate.js";
import { OutsideUsageCache, type OutsideRoot } from "./outside-cache.js";
import { PiUsageCache } from "./pi-sessions.js";
import { LimitHistory } from "./limit-history.js";
import {
  BACKEND_LIMITS_COMMAND,
  BACKEND_LOGS_COMMAND,
  BACKEND_USAGE_COMMAND,
  BACKEND_USAGE_SOURCES,
  LIMIT_SOURCES,
  OUTSIDE_LOG_SOURCES,
  USAGE_EXTENSION_ID,
  USAGE_LIMITS_COMMAND,
  USAGE_LIMITS_SOURCE,
  USAGE_THREADS_SOURCE,
  USAGE_SUMMARY_COMMAND,
  type BackendLogFolder,
  type BackendUsageAnswer,
  type BackendUsageSource,
  type BackendUsageThread,
  type BackendUsageTurn,
  type LimitSource,
  type OutsideLogSource,
  type UsageBilling,
  type UsageAccountIdentity,
  type UsageLimitAccount,
  type UsageLimitSourceReport,
  type UsageLimitWindow,
  USAGE_REDEEM_RESET_COMMAND, BACKEND_REDEEM_RESET_COMMAND,
  type UsageLimitsSummary,
  type UsageSummary,
} from "./protocol.js";

/** A scan younger than this answers without touching the disk, unless a turn ended since. */
export const SCAN_MAX_AGE_MS = 5 * 60_000;

/** Limits read younger than this answer without asking the kits again. */
export const LIMITS_MAX_AGE_MS = 5 * 60_000;

/** How long a first summary waits for the CLIs' logs before it answers with what is read so far; later ones do not wait. */
export const OUTSIDE_WAIT_MS = 1_500;

export interface UsageHostOptions {
  now?(): number;
  sources?: readonly BackendUsageSource[];
  limitSources?: readonly LimitSource[];
  logSources?: readonly OutsideLogSource[];
  outsideWaitMs?: number;
}

const BILLING = new Set<string>(["subscription", "api-key", "free", "local"]);

function billingOf(value: unknown): UsageBilling | undefined {
  return typeof value === "string" && BILLING.has(value) ? value as UsageBilling : undefined;
}

function turnsOf(value: unknown): BackendUsageTurn[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item): BackendUsageTurn[] => {
    const usage = usageOf(item);
    const at = item && typeof item === "object" ? finite((item as { at?: unknown }).at) : undefined;
    if (!usage || at === undefined) return [];
    const raw = item as Record<string, unknown>;
    const billing = billingOf(raw.billing);
    return [{
      ...usage,
      at,
      ...(typeof raw.provider === "string" && raw.provider ? { provider: raw.provider } : {}),
      ...(typeof raw.model === "string" && raw.model ? { model: raw.model } : {}),
      ...(billing ? { billing } : {}),
    }];
  });
}

/** Only a hash passes: an account id sent by mistake never reaches the page. */
function identityOf(value: unknown): UsageAccountIdentity | undefined {
  const raw = value && typeof value === "object" ? value as { provider?: unknown; key?: unknown } : undefined;
  if (typeof raw?.provider !== "string" || !/^[a-z0-9-]{1,40}$/u.test(raw.provider)) return undefined;
  return typeof raw.key === "string" && /^[0-9a-f]{64}$/u.test(raw.key) ? { provider: raw.provider, key: raw.key } : undefined;
}

function windowOf(value: unknown): UsageLimitWindow | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const used = typeof raw.usedPercent === "number" && Number.isFinite(raw.usedPercent) ? Math.max(0, Math.min(100, raw.usedPercent)) : undefined;
  const kind = raw.kind === "session" || raw.kind === "weekly" || raw.kind === "monthly" ? raw.kind : "other";
  if (typeof raw.id !== "string" || typeof raw.label !== "string" || used === undefined) return undefined;
  const resetsAt = finite(raw.resetsAt);
  const windowMinutes = finite(raw.windowMinutes);
  return { id: raw.id, kind, label: raw.label, usedPercent: used, ...(resetsAt ? { resetsAt } : {}), ...(windowMinutes ? { windowMinutes } : {}) };
}

/** Another kit's limits, kept to the agreed shape. */
export function readLimitsAnswer(value: unknown): UsageLimitAccount[] | undefined {
  const accounts = value && typeof value === "object" ? (value as { accounts?: unknown }).accounts : undefined;
  if (!Array.isArray(accounts)) return undefined;
  return accounts.flatMap((item): UsageLimitAccount[] => {
    if (!item || typeof item !== "object") return [];
    const raw = item as Record<string, unknown>;
    const checkedAt = finite(raw.checkedAt);
    if (typeof raw.id !== "string" || typeof raw.runtime !== "string" || typeof raw.label !== "string" || checkedAt === undefined) return [];
    const unavailable = raw.unavailable && typeof raw.unavailable === "object" ? raw.unavailable as { reason?: unknown; message?: unknown } : undefined;
    const why = unavailable?.reason === "unsupported" || unavailable?.reason === "failed" || unavailable?.reason === "signed-out" ? unavailable.reason : undefined;
    const identity = identityOf(raw.identity);
    return [{
      id: raw.id,
      runtime: raw.runtime,
      label: raw.label,
      ...(typeof raw.plan === "string" && raw.plan ? { plan: raw.plan } : {}),
      checkedAt,
      ...(typeof raw.managementUrl === "string" && /^https:\/\//u.test(raw.managementUrl) ? { managementUrl: raw.managementUrl } : {}),
      ...(raw.resetCredits && typeof raw.resetCredits === "object" && Number.isSafeInteger((raw.resetCredits as { availableCount?: unknown }).availableCount) && Number((raw.resetCredits as { availableCount?: unknown }).availableCount) >= 0 ? { resetCredits: {
        ...((raw.resetCredits as { pending?: unknown }).pending === true ? { pending: true } : {}),
        availableCount: Number((raw.resetCredits as { availableCount?: unknown }).availableCount),
        ...(finite((raw.resetCredits as { nextExpiresAt?: unknown }).nextExpiresAt) ? { nextExpiresAt: Number((raw.resetCredits as { nextExpiresAt?: unknown }).nextExpiresAt) } : {}),
        ...(typeof (raw.resetCredits as { unavailable?: unknown }).unavailable === "string" ? { unavailable: String((raw.resetCredits as { unavailable?: unknown }).unavailable) } : {}),
      } } : {}),
      windows: Array.isArray(raw.windows) ? raw.windows.flatMap((window) => windowOf(window) ?? []) : [],
      ...(why ? { unavailable: { reason: why, ...(typeof unavailable?.message === "string" ? { message: unavailable.message } : {}) } } : {}),
      ...(identity ? { identity } : {}),
    }];
  });
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function usageOf(value: unknown): BackendUsageThread["usage"] | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  const fields = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens", "costUsd", "turns"] as const;
  const usage: Partial<Record<(typeof fields)[number], number>> = {};
  for (const field of fields) {
    const number = finite(item[field]);
    if (number === undefined) return undefined;
    usage[field] = number;
  }
  return usage as NonNullable<BackendUsageThread["usage"]>;
}

/** Another kit's answer is data from outside this kit: keep only what has the agreed shape. */
/** The listed sources, then every kit that offered itself and is not listed. */
export function withOffered<T extends { extensionId: string }>(listed: readonly T[], offered: ReadonlyArray<{ id: string; name: string }>, make: (offer: { id: string; name: string }) => T): T[] {
  const known = new Set(listed.map((source) => source.extensionId));
  return [...listed, ...offered.filter((offer) => !known.has(offer.id) && offer.id !== USAGE_EXTENSION_ID).map(make)];
}

export function readBackendAnswer(value: unknown): BackendUsageAnswer | undefined {
  const threads = value && typeof value === "object" ? (value as { threads?: unknown }).threads : undefined;
  if (!Array.isArray(threads)) return undefined;
  const backend = (value as { backend?: unknown }).backend;
  return {
    ...(typeof backend === "string" && /^[a-z0-9][a-z0-9@._-]{0,63}$/u.test(backend) ? { backend } : {}),
    threads: threads.flatMap((item): BackendUsageThread[] => {
      if (!item || typeof item !== "object") return [];
      const thread = item as Record<string, unknown>;
      const updatedAt = finite(thread.updatedAt);
      if (typeof thread.threadId !== "string" || typeof thread.cwd !== "string" || updatedAt === undefined) return [];
      const usage = usageOf(thread.usage);
      const turns = turnsOf(thread.turns);
      return [{
        threadId: thread.threadId,
        ...(typeof thread.sessionId === "string" && thread.sessionId ? { sessionId: thread.sessionId } : {}),
        cwd: thread.cwd,
        updatedAt,
        ...(typeof thread.model === "string" && thread.model ? { model: thread.model } : {}),
        ...(usage ? { usage } : {}),
        ...(turns ? { turns } : {}),
      }];
    }),
  };
}

/** A kit's log folders, kept to the agreed shape: absolute paths of a known layout. */
export function readLogsAnswer(value: unknown): BackendLogFolder[] | undefined {
  const folders = value && typeof value === "object" ? (value as { folders?: unknown }).folders : undefined;
  if (!Array.isArray(folders)) return undefined;
  return folders.flatMap((item): BackendLogFolder[] => {
    const raw = item && typeof item === "object" ? item as Record<string, unknown> : undefined;
    if (!raw || (raw.format !== "codex" && raw.format !== "agent-sdk" && raw.format !== "opencode")) return [];
    if (typeof raw.path !== "string" || !isAbsolute(raw.path) || typeof raw.instance !== "string") return [];
    const billing = billingOf(raw.billing);
    return [{ format: raw.format, path: raw.path, instance: raw.instance, ...(billing ? { billing } : {}) }];
  });
}

/** Day starts from a client: finite, ascending, at most a year of them. */
export function readDays(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 366) return undefined;
  const days = value.map(finite);
  if (days.some((day, index) => day === undefined || (index > 0 && day <= days[index - 1]!))) return undefined;
  return days as number[];
}

function reason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\.$/u, "");
}

/**
 * The host half of `tau.usage`. It runs in a worker: it reads Pi's session
 * files and asks the backend kits for the totals they keep, and holds nothing
 * of the host's. Everything it reads is local; no provider is called.
 */
export function createUsageHostExtension(options: UsageHostOptions = {}): WorkerHostExtension & { permissions: string[] } {
  const now = options.now ?? Date.now;
  const sources = options.sources ?? BACKEND_USAGE_SOURCES;
  return {
    id: USAGE_EXTENSION_ID,
    name: "Usage",
    permissions: ["sessions"],
    async activate(context: WorkerHostExtensionContext) {
      const services = context.services;
      const cache = new PiUsageCache(join(services.stateDir, "pi-usage.json"));
      const outsideCache = new OutsideUsageCache(join(services.stateDir, "outside-usage.json"), now);
      const logSources = options.logSources ?? OUTSIDE_LOG_SOURCES;
      const outsideWait = options.outsideWaitMs ?? OUTSIDE_WAIT_MS;
      let loggedRoots: string | undefined;
      let loggedProblems = "";
      let scan: UsageScan | undefined;
      let stale = true;
      let reading: Promise<UsageScan> | undefined;

      const askBackend = async (source: BackendUsageSource & { offered?: boolean }): Promise<BackendScan> => {
        try {
          const answer = readBackendAnswer(await context.invokeHostExtension(source.extensionId, BACKEND_USAGE_COMMAND));
          if (!answer) return { source, error: `${source.label} answered in a shape this extension does not read` };
          // A kit that offered itself names its runtime; a listed one is named by the list.
          return { source: source.offered && answer.backend ? { ...source, backend: answer.backend } : source, answer };
        } catch (error) {
          return { source, error: reason(error) };
        }
      };

      /** The CLIs' own logs: folders from the kits, read in the background; a summary waits a moment for them. */
      const readOutside = async (): Promise<OutsideLogs> => {
        const errors: OutsideLogs["errors"] = [];
        const roots: OutsideRoot[] = [];
        await Promise.all(logSources.map(async (source) => {
          try {
            const folders = readLogsAnswer(await context.invokeHostExtension(source.extensionId, BACKEND_LOGS_COMMAND));
            if (!folders) { errors.push({ source, error: `${source.label} answered in a shape this extension does not read` }); return; }
            for (const folder of folders) roots.push({ format: folder.format, backend: source.backend, label: source.label, path: folder.path, ...(folder.billing ? { billing: folder.billing } : {}) });
          } catch (error) {
            errors.push({ source, error: reason(error) });
          }
        }));
        const named = roots.map((root) => root.path).sort().join(", ");
        if (named !== loggedRoots) { loggedRoots = named; services.log("usage.outside-folders", named || "none"); }
        let finished = false;
        const done = outsideCache.refresh(roots).then(
          () => {
            if (finished) stale = true;
            const problems = outsideCache.snapshot().roots.flatMap((report) => (report.problems ?? []).map((problem) => `${report.root.path}/${problem}`)).sort().join("; ");
            if (problems !== loggedProblems) { loggedProblems = problems; if (problems) services.log("usage.outside-unreadable", problems); }
          },
          (error: unknown) => services.log("usage.outside-read-failed", reason(error)),
        );
        // Only a first read is waited for; after it, the last counts answer at once and new ones follow.
        const wait = await outsideCache.readBefore() ? 0 : outsideWait;
        let timer: ReturnType<typeof setTimeout> | undefined;
        if (wait > 0) await Promise.race([done, new Promise<void>((resolve) => { timer = setTimeout(resolve, wait); })]);
        clearTimeout(timer);
        // Past this point a read that ends later makes the next summary read again.
        finished = true;
        return { scan: outsideCache.snapshot(), errors };
      };

      const read = async (): Promise<UsageScan> => {
        stale = false;
        const asked = withOffered(sources, await context.offering(USAGE_THREADS_SOURCE), (offer) => ({ extensionId: offer.id, backend: offer.id, label: offer.name, offered: true }));
        const [pi, backends, outside] = await Promise.all([cache.scan(services.sessionsDir), Promise.all(asked.map(askBackend)), readOutside()]);
        return { scannedAt: now(), sessionsDir: services.sessionsDir, pi, backends, outside };
      };

      const current = (refresh: boolean): Promise<UsageScan> => {
        if (reading) return reading;
        if (!refresh && scan && !stale && now() - scan.scannedAt < SCAN_MAX_AGE_MS) return Promise.resolve(scan);
        reading = read().then((next) => { scan = next; return next; }).finally(() => { reading = undefined; });
        return reading;
      };

      const stopObserving = await services.registerTurnObserver({ ended: () => { stale = true; } });

      /** Core's prices for the rows and entries; the runtimes' own when this core has none to give. */
      const price = async (summary: UsageSummary): Promise<UsageSummary> => {
        if (summary.rows.length === 0 || !services.priceUsage) return summary;
        const entries = summary.entries ?? [];
        try {
          // Ask core for the token-equivalent of free/local entries as a hypothetical
          // subscription: that route reads API prices without changing their billing.
          const hypothetical = entries.filter((entry) => entry.billing === "free" || entry.billing === "local");
          const priced = await services.priceUsage([...summary.rows, ...entries, ...hypothetical.map((entry) => ({ ...entry, billing: "subscription" as const, costUsd: 0, apiValueUsd: 0 }))].map((row) => ({
            ...(row.provider ? { provider: row.provider } : {}),
            model: row.modelId ?? row.model,
            ...(row.billing ? { billing: row.billing } : {}),
            inputTokens: row.inputTokens,
            outputTokens: row.outputTokens,
            cacheReadTokens: row.cacheReadTokens,
            cacheWriteTokens: row.cacheWriteTokens,
            totalTokens: row.totalTokens,
            // The row was summed unpriced; a subscription's runtime figure sits in its value.
            costUsd: row.costUsd + row.apiValueUsd,
            turns: row.requests,
          })));
          const prices = priced.map((entry): RowPrice => ({ ...(entry.billing ? { billing: entry.billing } : {}), costUsd: entry.costUsd, apiValueUsd: entry.apiValueUsd, source: entry.source }));
          const rows = applyPrices(summary, prices.slice(0, summary.rows.length));
          if (!summary.entries) return rows;
          const equivalents = new Map(hypothetical.map((entry, index) => [entry, prices[summary.rows.length + entries.length + index]]));
          const daily = priceEntries(entries.map((entry) => ({ ...entry, costUsd: entry.costUsd + entry.apiValueUsd })), prices.slice(summary.rows.length));
          return { ...rows, entries: daily.map((entry, index) => {
            const equivalent = equivalents.get(entries[index]!);
            const value = equivalent ? equivalent.apiValueUsd : entry.costUsd + entry.apiValueUsd;
            const known = equivalent ? equivalent.source !== "none" : entry.priceSource !== "none";
            return known ? { ...entry, apiEquivalentUsd: value } : entry;
          }) };
        } catch (error) {
          services.log("usage.price-failed", reason(error));
          return summary;
        }
      };

      // A cold cache over a long history may take longer than a command's timeout.
      context.registerCommand(USAGE_SUMMARY_COMMAND, async (input): Promise<UsageSummary> => {
        const request = input && typeof input === "object" ? input as { since?: unknown; refresh?: unknown; days?: unknown } : {};
        const since = finite(request.since);
        const days = readDays(request.days);
        const result = await current(request.refresh === true);
        return price(summarize(result, { ...(since === undefined ? {} : { since }), ...(days ? { days } : {}) }));
      }, { access: "read", long: true });

      const limitSources = options.limitSources ?? LIMIT_SOURCES;
      const history = new LimitHistory(join(services.stateDir, "limit-history.json"), readLimitsAnswer);
      let limits: UsageLimitsSummary | undefined;
      let readingLimits: Promise<UsageLimitsSummary> | undefined;
      const readLimits = async (refresh: boolean): Promise<UsageLimitsSummary> => {
        await history.load(now()).catch((error) => services.log("usage.history-read-failed", reason(error)));
        const asked = withOffered(limitSources, await context.offering(USAGE_LIMITS_SOURCE), (offer) => ({ extensionId: offer.id, label: offer.name }));
        const answers = await Promise.all(asked.map(async (source): Promise<{ source: LimitSource; accounts?: UsageLimitAccount[]; error?: string }> => {
          try {
            const accounts = readLimitsAnswer(await context.invokeHostExtension(source.extensionId, BACKEND_LIMITS_COMMAND, refresh ? { refresh } : {}));
            return accounts ? { source, accounts } : { source, error: `${source.label} answered in a shape this extension does not read` };
          } catch (error) {
            return { source, error: reason(error) };
          }
        }));
        const reports = answers.map(({ source, accounts, error }): UsageLimitSourceReport => {
          const base = { extensionId: source.extensionId, label: source.label };
          if (!accounts) return { ...base, status: "unavailable", detail: `Not available: ${error ?? "no answer"}.` };
          if (accounts.length === 0) return { ...base, status: "empty", detail: source.extensionId === "tau.pi-limits" ? "No subscription provider has reported limits yet; they come with its next answer." : "No account reports limits." };
          const windows = accounts.reduce((sum, account) => sum + account.windows.length, 0);
          return { ...base, status: "ok", detail: `${accounts.length} ${accounts.length === 1 ? "account" : "accounts"}, ${windows} ${windows === 1 ? "window" : "windows"}.` };
        });
        const accounts = answers.flatMap((answer) => {
          if (answer.accounts && !answer.accounts.some((account) => account.unavailable?.reason === "failed")) return answer.accounts;
          const previous = history.latest(answer.source.extensionId);
          if (!answer.accounts) return previous.map((account) => ({ ...account, unavailable: { reason: "failed" as const, message: answer.error ?? "Could not refresh limits." } }));
          return answer.accounts.map((account) => account.unavailable?.reason === "failed"
            ? { ...(previous.find((old) => old.id === account.id) ?? account), unavailable: account.unavailable }
            : account);
        });
        const samples = await history.record(answers.map((answer) => ({ source: answer.source.extensionId, accounts: answer.accounts })), now())
          .catch((error) => { services.log("usage.history-write-failed", reason(error)); return []; });
        return { checkedAt: now(), accounts, sources: reports, history: samples };
      };
      context.registerCommand(USAGE_LIMITS_COMMAND, async (input): Promise<UsageLimitsSummary> => {
        const refresh = Boolean(input && typeof input === "object" && (input as { refresh?: unknown }).refresh);
        if (!refresh && limits && now() - limits.checkedAt < LIMITS_MAX_AGE_MS) return limits;
        readingLimits ??= readLimits(refresh).then((next) => { limits = next; return next; }).finally(() => { readingLimits = undefined; });
        return readingLimits;
      }, { access: "read", long: true });

      context.registerCommand(USAGE_REDEEM_RESET_COMMAND, async (input) => {
        const request = input as { runtime?: unknown; accountId?: unknown; identity?: unknown; checkPending?: unknown } | undefined;
        const runtime = request?.runtime;
        if (typeof runtime !== "string" || typeof request?.accountId !== "string") throw new HostCommandError("Choose an account to reset.");
        const source = limitSources.find((entry) => entry.extensionId === (runtime.split("@")[0] === "codex" ? "tau.codex" : runtime.split("@")[0] === "claude-code" ? "tau.claude-code" : ""));
        if (!source) throw new HostCommandError("This provider does not support resets.");
        const fresh = await readLimits(true);
        const account = fresh.accounts.find((entry) => entry.runtime === runtime && entry.id === request.accountId);
        if (!account) throw new HostCommandError("No reset is available for this account.");
        if (request.identity !== undefined && account.identity?.key !== request.identity) throw new HostCommandError("The account changed. Refresh before using a reset.");
        try { return await context.invokeHostExtension(source.extensionId, BACKEND_REDEEM_RESET_COMMAND, { runtime, identity: request.identity, checkPending: request.checkPending === true }); }
        finally { limits = undefined; }
      }, { long: true });
      return async () => {
        stopObserving();
        if (reading) await reading;
        await outsideCache.drain();
      };
    },
  };
}

export default createUsageHostExtension;
