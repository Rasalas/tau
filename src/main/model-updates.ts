import type { UiRuntimeToolsState } from "../shared/contracts.js";
import { join } from "node:path";
import { RELEASE_PUBLIC_KEYS } from "../shared/release-keys.js";
import { modelCatalogKeys, SignedModelCatalog } from "./model-catalog.js";
import { PiPackageCatalog } from "./pi-package-catalog.js";
import { ModelDirectory } from "./model-directory.js";
import { setModelDirectory, updateOpenCodeProviders, useModelCatalog } from "./pi-model-runtime.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** One schedule for the host, independent of the number of windows and threads. */
export function followModelCatalog(options: {
  folder: string;
  agentDir: string;
  log(label: string, detail?: string): void;
  changed(fromDisk: boolean): void;
  revalidate(maxAgeMs: number): Promise<void>;
  env?: NodeJS.ProcessEnv;
  delayMs?: number;
  everyMs?: number;
}) {
  const { folder, agentDir, log } = options;
  const env = options.env ?? process.env;
  const offline = env.TAU_NO_MODEL_CATALOG === "1" || env.PI_OFFLINE !== undefined;
  const url = env.TAU_MODEL_CATALOG_URL?.trim();
  const feed = new SignedModelCatalog({ file: join(folder, "model-catalog.json"), keys: modelCatalogKeys(env, RELEASE_PUBLIC_KEYS), ...(url ? { url } : {}), log });
  const directory = new ModelDirectory({ file: join(folder, "model-directory.json"), log });
  // A custom feed is an explicit choice of trust source.
  const packages = url ? undefined : new PiPackageCatalog({ file: join(folder, "pi-package-catalog.json"), log });
  const catalog = () => packages?.merge(feed.current()) ?? feed.current();
  setModelDirectory(directory);
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let checking: { forced: boolean; result: Promise<boolean> } | undefined;

  const ready = Promise.all([feed.load(), directory.load()]).then(async () => {
    if (disposed) return;
    await packages?.load(feed.current());
    const held = catalog();
    if (disposed || (!held && !directory.checkedAt)) return;
    if (held) useModelCatalog(held, agentDir);
    options.changed(true);
  });

  const run = async (force: boolean) => {
    await ready;
    if (disposed || offline) return false;
    const [newCatalog, newDetails, newPackage] = await Promise.all([
      feed.refresh(force || feed.lastCheckFailed),
      directory.refresh(force || directory.lastCheckFailed),
      packages?.refresh(feed.current(), force || packages.lastCheckFailed),
    ]);
    if (disposed) return false;
    if (newDetails) updateOpenCodeProviders(agentDir);
    if (newCatalog || newPackage) useModelCatalog(catalog(), agentDir);
    const changed = Boolean(newCatalog || newDetails || newPackage);
    if (changed) options.changed(false);
    return changed;
  };
  const check = (force: boolean) => {
    const pending = checking;
    if (pending && (!force || pending.forced)) return pending.result;
    // A periodic pass may skip either download because its cache is still fresh.
    const result = (pending ? pending.result.then(() => run(true)) : run(force)).finally(() => {
      if (checking?.result === result) checking = undefined;
    });
    checking = { forced: force, result };
    return result;
  };
  const failed = () => feed.lastCheckFailed || directory.lastCheckFailed || packages?.lastCheckFailed === true;
  const period = options.everyMs ?? HOUR;
  let retry = MINUTE;
  let due = 0;
  let nextRuntimeCheck = 0;
  function schedule(ms: number) {
    if (disposed || offline) return;
    clearTimeout(timer);
    due = Date.now() + ms;
    timer = setTimeout(background, ms);
    timer.unref?.();
  }
  function background() {
    if (!timer || disposed) return;
    clearTimeout(timer);
    timer = undefined;
    const wasStale = failed();
    void check(false).then(async (changed) => {
      // A retry for a single endpoint should not restart all the runtime probes.
      if (disposed || (!changed && Date.now() < nextRuntimeCheck && !(wasStale && !failed()))) return;
      nextRuntimeCheck = Date.now() + period;
      await options.revalidate(changed ? 0 : HOUR);
    }).catch((error: unknown) => log("model-catalog.refresh-failed", String(error)))
      .finally(() => {
        schedule(failed() ? Math.min(period, retry) : period);
        retry = failed() ? Math.min(period, retry * 2) : MINUTE;
      });
  }
  schedule(options.delayMs ?? 30_000);
  return {
    ready,
    status(): NonNullable<UiRuntimeToolsState["modelCatalog"]> {
      const times = [feed.checkedAt, directory.checkedAt, ...(packages ? [packages.checkedAt] : [])];
      const checkedAt = times.every((time) => time !== undefined) ? Math.min(...times) : undefined;
      const state = offline ? "offline" : failed() ? "stale" : checkedAt === undefined ? "waiting" : "ready";
      return { state, ...(checkedAt !== undefined ? { checkedAt } : {}) };
    },
    // Timers can pause during laptop sleep. Opening a picker on any client
    // catches up by wall time without holding up the cached response.
    catchUp() {
      if (timer && Date.now() >= due) background();
    },
    async refresh() {
      await check(true);
      if (failed() && timer && due > Date.now() + MINUTE) schedule(MINUTE);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (timer) clearTimeout(timer);
      setModelDirectory();
      useModelCatalog(undefined, agentDir);
    },
  };
}
