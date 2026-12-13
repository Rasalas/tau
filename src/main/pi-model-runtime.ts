import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Provider } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { opencodeProvider } from "@earendil-works/pi-ai/providers/opencode";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import { catalogReleaseDate, withModelCatalog, withoutModelCatalog, type ModelCatalog } from "./model-catalog.js";
import { withOpenCodeCatalog } from "./opencode-catalog.js";
import { ModelDirectory } from "./model-directory.js";
import { blockedPiLogin } from "./model-login.js";

const MODEL_REFRESH_TIMEOUT_MS = 5_000;
export interface PiModelRuntimeOptions {
  /** Upper bound for the catalog refresh at start-up; a slow CI host needs more than a laptop. */
  refreshTimeoutMs?: number;
}

let directory = new ModelDirectory();
let managed = false;

export function modelDetails(provider: string, id: string) {
  return directory.lookup(provider, id);
}

/** Tau's signed catalog (`SignedModelCatalog`), added to every runtime this process builds. */
let signedCatalog: ModelCatalog | undefined;
/** Runtimes built so far, so a catalog that arrives later reaches them too. */
const liveRuntimes = new Map<WeakRef<ModelRuntime>, string>();

/** When a model came out, where models.dev or Tau's catalog said so. */
export function modelReleaseDate(id: string): string | undefined {
  return catalogReleaseDate(signedCatalog, id) ?? directory.releasedAt(id);
}

/** The providers `~/.pi/agent/models.json` shapes itself; the catalog leaves those to the user. */
function configuredProviders(agentDir: string): Set<string> {
  try {
    const providers = (JSON.parse(readFileSync(join(agentDir, "models.json"), "utf8")) as { providers?: unknown }).providers;
    return new Set(providers && typeof providers === "object" ? Object.keys(providers) : []);
  } catch {
    return new Set();
  }
}

/** Publish only additions. Never replace a native provider registered by another extension. */
function applyModelCatalog(runtime: ModelRuntime, agentDir: string, catalog: ModelCatalog | undefined): void {
  if (!catalog) return;
  const own = configuredProviders(agentDir);
  const candidates = new Set(catalog.models.map((entry) => entry.provider));
  for (const id of runtime.getRegisteredProviderIds()) {
    const installed = runtime.getRegisteredNativeProvider(id);
    if (!installed || withoutModelCatalog(installed) === installed) continue;
    if (!candidates.has(id) || own.has(id)) runtime.unregisterProvider(id);
  }
  for (const id of candidates) {
    if (own.has(id) || runtime.getRegisteredProviderConfig(id)) continue;
    const installed = runtime.getRegisteredNativeProvider(id);
    if (installed && withoutModelCatalog(installed) === installed) continue;
    const current = installed ?? runtime.getProvider(id);
    if (!current) continue;
    const base = withoutModelCatalog(current);
    const wrapped = withModelCatalog(base, catalog);
    if (wrapped) runtime.registerNativeProvider(wrapped);
  }
}

/**
 * Hands a newer signed catalog to every runtime built so far and to those to
 * come. A runtime keeps the models it already has; the catalog only adds.
 */
export function useModelCatalog(catalog: ModelCatalog | undefined, agentDir: string): void {
  signedCatalog = catalog;
  for (const [ref, home] of liveRuntimes) {
    const runtime = ref.deref();
    if (!runtime) liveRuntimes.delete(ref);
    else if (home === agentDir) applyModelCatalog(runtime, home, catalog);
  }
}

/** First paint uses disk. Only standalone Pi runtimes need to fetch their own directory. */
export function setModelDirectory(next?: ModelDirectory): void {
  managed = next !== undefined;
  directory = next ?? new ModelDirectory();
}

export function resetOpenCodeCatalogCache(): void {
  setModelDirectory();
}

const openCodeRegistrations = new WeakSet<Provider>();

function openCodeProviders(): Provider[] {
  return [opencodeGoProvider(), opencodeProvider()].map((provider) => {
    const wrapped = withOpenCodeCatalog(provider, directory.openCode);
    openCodeRegistrations.add(wrapped);
    return wrapped;
  });
}

export function updateOpenCodeProviders(agentDir: string): void {
  for (const [ref, home] of liveRuntimes) {
    const runtime = ref.deref();
    if (!runtime) liveRuntimes.delete(ref);
    else if (home === agentDir) {
      for (const provider of openCodeProviders()) {
        const registered = runtime.getRegisteredNativeProvider(provider.id);
        if (registered && openCodeRegistrations.has(registered)) runtime.registerNativeProvider(provider);
      }
    }
  }
}

const checkedAt = new WeakMap<ModelRuntime, number>();

/** Pi can refresh account-specific catalogs itself. Never ask it to use an agy login for discovery. */
async function refreshNative(runtime: ModelRuntime, signal: AbortSignal, force = false): Promise<void> {
  const providers = runtime.getProviders();
  // The initial credential snapshot can be incomplete. Check only the kind of
  // credential if this build of Pi offers Google subscription OAuth.
  const googlePlan = providers.some(({ id, auth }) => id === "google" && auth.oauth?.isSubscription);
  const oldLogin = googlePlan && await runtime.listCredentials({ signal })
    .then((entries) => entries.some((entry) => entry.providerId === "google" && entry.type === "oauth"), () => true);
  const allowed = providers.filter(({ id }) => id !== "google-antigravity" && !(id === "google" && oldLogin) && !blockedPiLogin(runtime, id));
  await runtime.refresh({
    signal, allowNetwork: process.env.PI_OFFLINE === undefined,
    ...(force ? { force } : {}),
    ...(allowed.length < providers.length ? { providers: allowed.map(({ id }) => id) } : {}),
  });
  checkedAt.set(runtime, Date.now());
}

/** One host runtime owns online discovery. Pi's persistent cache serves the other sessions. */
export async function revalidatePiCatalog(runtime: ModelRuntime, force: boolean, active?: ModelRuntime): Promise<boolean> {
  const last = checkedAt.get(runtime);
  // A custom runtime supplied by the embedding host owns its own refresh policy.
  if (last === undefined || process.env.PI_OFFLINE !== undefined) return false;
  const age = Date.now() - last;
  if (!force && age >= 0 && age < 60 * 60_000) return false;
  await refreshNative(runtime, AbortSignal.timeout(MODEL_REFRESH_TIMEOUT_MS), force);
  if (active && active !== runtime && checkedAt.has(active)) {
    await active.refresh({ allowNetwork: false, signal: AbortSignal.timeout(MODEL_REFRESH_TIMEOUT_MS) }).catch(() => undefined);
  }
  return true;
}

/**
 * Create Pi's model runtime with bounded remote catalog refresh and persistent
 * cache reuse. The OpenCode providers carry models.dev's catalog as plain
 * model lists, so registering them publishes those models at once and no
 * refresh has to fetch anything for them: Pi's own unawaited refreshes after
 * `registerNativeProvider` have nothing of ours to lose.
 */
export async function createPiModelRuntime(agentDir: string, options: PiModelRuntimeOptions = {}): Promise<ModelRuntime> {
  const online = process.env.PI_OFFLINE === undefined;
  if (managed) await directory.load();
  else if (online && process.env.TAU_NO_MODEL_CATALOG !== "1") await directory.refresh();
  const runtime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    refreshOnCreate: false,
  });
  const opencode = openCodeProviders();
  for (const provider of opencode) runtime.registerNativeProvider(provider);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.refreshTimeoutMs ?? MODEL_REFRESH_TIMEOUT_MS);
  try {
    await refreshNative(runtime, controller.signal);
    // registerNativeProvider leaves an unawaited refresh behind whose store
    // reload can land after ours and drop what we published. Recomposing the
    // provider is synchronous and idempotent, so one more pass restores it.
    const lost = opencode.filter((provider) => provider.getModels().some((model) => runtime.getModel(provider.id, model.id) === undefined));
    if (lost.length > 0) await runtime.refresh({ providers: lost.map((provider) => provider.id), allowNetwork: false, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
  // Pi refreshes all providers after each registration. Let its own catalog
  // finish first, then publish missing models synchronously on the warmed runtime.
  applyModelCatalog(runtime, agentDir, signedCatalog);
  liveRuntimes.set(new WeakRef(runtime), agentDir);
  return runtime;
}
