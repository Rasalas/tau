import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { UsageLimitAccount, UsageLimitWindow } from "../usage/protocol.js";
import { cliEnvironment, type AntigravityProfile } from "./profile.js";

const run = promisify(execFile);

interface Bucket {
  id?: unknown;
  name?: unknown;
  remaining_fraction?: unknown;
  reset_time?: unknown;
  window?: unknown;
}

function label(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 100) : fallback;
}

/** Keep only quota windows. No conversation data, account identifiers or CLI diagnostics. */
export function quotaWindows(stdout: string): UsageLimitWindow[] | null {
  const output = JSON.parse(stdout) as { status?: unknown; command?: { name?: unknown; data?: { groups?: Array<{ name?: unknown; buckets?: Bucket[] }> } } };
  if (output?.status === "DENIED" || output?.status === "UNAUTHENTICATED" || output?.status === "PERMISSION_DENIED") return null;
  const groups = output?.command?.data?.groups;
  if (output?.status !== "SUCCESS" || output.command?.name !== "usage" || !Array.isArray(groups)) return [];
  const windows: UsageLimitWindow[] = [];
  const ids = new Set<string>();
  for (const group of groups) {
    if (!Array.isArray(group?.buckets)) continue;
    for (const bucket of group.buckets) {
      const remaining = bucket?.remaining_fraction;
      if (typeof remaining !== "number" || !Number.isFinite(remaining) || typeof bucket.id !== "string" || !bucket.id || ids.has(bucket.id)) continue;
      ids.add(bucket.id);
      const reset = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : NaN;
      const kind = bucket.window === "5h" ? "session" : bucket.window === "weekly" ? "weekly" : "other";
      const title = kind === "session" ? "5-hour" : kind === "weekly" ? "Weekly" : label(bucket.name, "Quota");
      windows.push({
        id: bucket.id, kind, label: `${label(group.name, "Antigravity")} · ${title}`,
        usedPercent: Math.min(100, Math.max(0, (1 - remaining) * 100)),
        ...(reset > 0 ? { resetsAt: reset } : {}),
        ...(kind === "other" ? {} : { windowMinutes: kind === "session" ? 300 : 10_080 }),
      });
    }
  }
  return windows;
}

export async function readQuota(command: string, profile: AntigravityProfile, base: NodeJS.ProcessEnv, fileLogin: boolean, signal: AbortSignal): Promise<UsageLimitWindow[] | null> {
  const env = cliEnvironment(base);
  // usage has no --gemini-dir. Present the very same ACP directory at the CLI's
  // default location for a file login. Only Google opens the credential.
  const home = fileLogin ? await mkdtemp(join(profile.geminiHome, ".usage-")) : undefined;
  try {
    if (home) {
      await mkdir(join(home, ".gemini"), { mode: 0o700 });
      await symlink(profile.acpDirectory, join(home, ".gemini", "antigravity-cli"), process.platform === "win32" ? "junction" : "dir");
      env.HOME = env.USERPROFILE = home;
      env.AGY_ACP_FORCE_FILE_STORAGE = "1";
    }
    signal.throwIfAborted();
    const { stdout } = await run(command, ["usage", "--json"], {
      cwd: profile.geminiHome, env, signal, timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 1_048_576, windowsHide: true,
    });
    return quotaWindows(stdout);
  } catch (error) {
    // Separate an explicit refusal from a transient failure without publishing CLI output.
    const { stdout, stderr: diagnostic } = error as { stdout?: unknown; stderr?: unknown };
    if (typeof stdout === "string" && stdout) {
      try { if (quotaWindows(stdout) === null) return null; } catch { /* The CLI may fail before writing JSON. */ }
    }
    if (typeof diagnostic === "string" && /please sign in|permission.denied|access denied|unauthenticated/iu.test(diagnostic)) return null;
    throw error;
  } finally {
    if (home) await rm(home, { recursive: true, force: true });
  }
}

/** Share concurrent refreshes. Changing the sign-in or revoking access discards late results. */
export function createQuotaReader(read: (signal: AbortSignal) => Promise<UsageLimitWindow[] | null>) {
  let active: { id: string; abort: AbortController; result: Promise<UsageLimitAccount[]> } | undefined;
  const cancel = () => { active?.abort.abort(); active = undefined; };
  return {
    cancel,
    accounts(id: string | undefined): Promise<UsageLimitAccount[]> {
      if (!id) { cancel(); return Promise.resolve([]); }
      if (active?.id === id) return active.result;
      cancel();
      const abort = new AbortController();
      const result = read(abort.signal).catch(() => []).then((windows): UsageLimitAccount[] => {
        if (abort.signal.aborted) return [];
        const account = { id, runtime: "antigravity", label: "Antigravity", checkedAt: Date.now(), windows: windows ?? [] };
        if (windows === null) return [{ ...account, unavailable: { reason: "unsupported", message: "Antigravity denied access. Plan checks are off. Check your sign-in before enabling them again." } }];
        return [windows.length ? account : {
          ...account, unavailable: { reason: "failed", message: "Could not read limits with agy usage. Check your Antigravity sign-in and refresh." },
        }];
      }).finally(() => { if (active?.abort === abort) active = undefined; });
      active = { id, abort, result };
      return result;
    },
  };
}
