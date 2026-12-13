import { SettingsManager, type ModelRuntime } from "@earendil-works/pi-coding-agent";
import { getBuiltinModels, getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";
import type { UiModel } from "../shared/contracts.js";
import type { HostThread } from "./host-extensions.js";
import { modelAttribution } from "./model-attribution.js";
import { completeText } from "./model-completion.js";
import { blockedPiLogin, modelLogin } from "./model-login.js";
import type { PiModelData } from "./model-price-book.js";
import { createPiModelRuntime } from "./pi-model-runtime.js";
import { requireCapability, type CompletionRequest, type ThreadRuntimeBackend } from "./runtime-types.js";
import { reachableCompletionModels, type ReportedModels } from "./small-completion-model.js";

const builtinEndpoints = new Map(getBuiltinProviders().map((provider) => [
  provider as string,
  new Set(getBuiltinModels(provider).map((model) => model.baseUrl.replace(/\/+$/u, ""))),
]));

/** Exposes a runtime's short requests and native titles through the host facade. */
export function hostThreadCompletionServices(backend: ThreadRuntimeBackend): Pick<HostThread, "complete" | "modelApi" | "nativeTitle" | "completionModels"> {
  const { titles, completions } = backend.capabilities;
  return {
    ...(titles ? { nativeTitle: () => titles.title() } : {}),
    ...(completions?.models ? { completionModels: () => completions.models!() } : {}),
    complete: (provider, modelId, request) => requireCapability(backend, "completions").complete(provider, modelId, request),
    modelApi: () => backend.capabilities.completions?.modelApi(),
  };
}

/**
 * One short answer for an extension's small job — a thread title, a branch
 * name, a commit message. It runs on the user's own model configuration in
 * `~/.pi/agent`, deliberately apart from the thread the job is about: which
 * program answers a conversation says nothing about which model should name
 * it, and a thread whose runtime cannot complete at all would otherwise go
 * unnamed.
 */
export interface HostCompletionOptions {
  agentDir: string;
  cwd(): string;
  /** The model runtime to complete on; the user's Pi configuration otherwise. */
  createRuntime?(agentDir: string): Promise<ModelRuntime>;
  settings?(cwd: string, agentDir: string): { getDefaultProvider(): string | undefined; getDefaultModel(): string | undefined };
  /** What other runtimes' logins report they reach; a subscription offer they leave out is not offered. */
  reports?(): Promise<readonly ReportedModels[]>;
}

export class HostCompletions {
  private cached?: Promise<ModelRuntime>;

  constructor(private readonly options: HostCompletionOptions) {}

  /** What `complete` can be asked for: the user's own catalog, whichever runtime owns the visible thread. */
  async models(): Promise<UiModel[]> {
    const runtime = await this.runtime();
    const defaultModel = this.resolve(runtime, undefined);
    const offers = (await runtime.getAvailable()).filter((model) => !blockedPiLogin(runtime, model.provider)).map((model): UiModel => ({
      provider: model.provider,
      id: model.id,
      name: model.name ?? model.id,
      // Pi keeps built-in offers after an endpoint override; their availability is unverified.
      ...(model.baseUrl && builtinEndpoints.has(model.provider) && !builtinEndpoints.get(model.provider)!.has(model.baseUrl.replace(/\/+$/u, ""))
        ? { completionPreference: model.provider === defaultModel?.provider && model.id === defaultModel?.id ? "default" : "configured" } : {}),
      ...(modelLogin(runtime, model.provider) ? { login: "subscription" as const } : {}),
    }));
    return reachableCompletionModels(offers, await this.options.reports?.().catch(() => []) ?? []);
  }

  /**
   * The same configuration as a catalog's source: what it reaches, everything
   * Pi's model data knows (for prices), and the default a new Pi thread takes.
   */
  async catalogData(): Promise<{ available: readonly PiModelData[]; known(): readonly PiModelData[]; subscription(provider: string): boolean; defaultModel?: PiModelData }> {
    const runtime = await this.runtime();
    const defaultModel = this.resolve(runtime, undefined);
    return {
      available: (await runtime.getAvailable()).filter((model) => !blockedPiLogin(runtime, model.provider)),
      known: () => runtime.getModels(),
      subscription: (provider) => modelLogin(runtime, provider) === "subscription",
      ...(defaultModel && !blockedPiLogin(runtime, defaultModel.provider) ? { defaultModel } : {}),
    };
  }

  /** The runtime every small job completes on; its credential store is Pi's own file. */
  modelRuntime(): Promise<ModelRuntime> {
    return this.runtime();
  }

  private runtime(): Promise<ModelRuntime> {
    return (this.cached ??= (this.options.createRuntime ?? createPiModelRuntime)(this.options.agentDir));
  }

  async complete(request: CompletionRequest, model?: { provider: string; id: string }): Promise<string> {
    const runtime = await this.runtime();
    const resolved = this.resolve(runtime, model);
    if (!resolved) {
      throw new Error(model
        ? `Unknown model: ${model.provider}/${model.id}`
        : "No model is configured for this. Choose one in the extension's settings, or set a default model in ~/.pi/agent.");
    }
    return completeText(runtime, resolved, request, modelAttribution(resolved));
  }

  /** The named model, else Pi's own default; a default without a provider is matched by id. */
  private resolve(runtime: ModelRuntime, model: { provider: string; id: string } | undefined): ReturnType<ModelRuntime["getModel"]> {
    if (model) return runtime.getModel(model.provider, model.id);
    const settings = (this.options.settings ?? ((cwd, agentDir) => SettingsManager.create(cwd, agentDir)))(this.options.cwd(), this.options.agentDir);
    const id = settings.getDefaultModel();
    if (!id) return undefined;
    const provider = settings.getDefaultProvider();
    return provider ? runtime.getModel(provider, id) : runtime.getModels().find((candidate) => candidate.id === id);
  }
}
