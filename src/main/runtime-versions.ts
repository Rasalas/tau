import type { RuntimeToolVersion, ThreadBackendKind } from "../shared/contracts.js";
import { runtimeUpdatesOff } from "./cli-versions.js";
import type { HostRuntimeBackendProvider } from "./host-extensions.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RuntimeVersionsOptions {
  providers(): Iterable<HostRuntimeBackendProvider>;
  /** Whether any project uses the runtime; one nobody uses is left unasked (an explicit `recheck` still asks). */
  inUse?(kind: ThreadBackendKind): boolean;
  /** A backend answered with something new; the host republishes its catalog. */
  onChange(): void;
  /** Runs before a backend's new version is published (what Tau does about updates is known by then). */
  prepare?(kind: ThreadBackendKind): Promise<void>;
  log(label: string, detail?: string): void;
  now?(): number;
  maxAgeMs?: number;
  /** Read for `TAU_NO_RUNTIME_UPDATES`, which drops every `latest`; `process.env` by default. */
  env?: NodeJS.ProcessEnv;
}

/**
 * The version each registered backend reports for the program it drives.
 * Asking may spawn a process or reach a registry, so it never holds up a
 * snapshot: the first one goes without and a catalog update follows.
 * With `TAU_NO_RUNTIME_UPDATES=1` no version carries a `latest`, so no client
 * offers an update, whatever a backend found.
 */
export class RuntimeVersions {
  private readonly known = new Map<ThreadBackendKind, RuntimeToolVersion>();
  /** When each kind was last asked, and of which provider: a kind registered anew is asked again. */
  private readonly asked = new Map<ThreadBackendKind, { at: number; provider: HostRuntimeBackendProvider }>();

  constructor(private readonly options: RuntimeVersionsOptions) {}

  get(kind: ThreadBackendKind): RuntimeToolVersion | undefined {
    const version = this.known.get(kind);
    return version ? { ...version } : undefined;
  }

  /** Asks one backend again now: its program changed. */
  recheck(kind: ThreadBackendKind): Promise<void> {
    const provider = [...this.options.providers()].find((candidate) => candidate.kind === kind);
    if (!provider?.version) return Promise.resolve();
    return this.ask(provider);
  }

  /** Asks every backend it has not asked today, and one registered since. */
  refresh(): void {
    const now = (this.options.now ?? Date.now)();
    for (const provider of this.options.providers()) {
      if (!provider.version || this.options.inUse?.(provider.kind) === false) continue;
      const asked = this.asked.get(provider.kind);
      if (asked?.provider === provider && now >= asked.at && now - asked.at < (this.options.maxAgeMs ?? DAY_MS)) continue;
      void this.ask(provider, now);
    }
  }

  private async ask(provider: HostRuntimeBackendProvider, at = (this.options.now ?? Date.now)()): Promise<void> {
    const request = { at, provider };
    this.asked.set(provider.kind, request);
    let version: RuntimeToolVersion | undefined;
    try {
      version = await provider.version!();
    } catch (error) {
      this.options.log("runtime-version.failed", `${provider.kind}: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    // A manual refresh or a replaced account can finish before its predecessor.
    if (this.asked.get(provider.kind) !== request) return;
    if (version?.latest !== undefined && runtimeUpdatesOff(this.options.env)) {
      const { latest: _latest, ...rest } = version;
      version = rest;
    }
    const previous = this.known.get(provider.kind);
    if (JSON.stringify(previous) === JSON.stringify(version)) return;
    await this.options.prepare?.(provider.kind).catch(() => undefined);
    if (this.asked.get(provider.kind) !== request) return;
    if (version) this.known.set(provider.kind, { ...version });
    else this.known.delete(provider.kind);
    this.options.onChange();
  }
}
