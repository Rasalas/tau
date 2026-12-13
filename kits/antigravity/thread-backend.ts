import { AcpRequestError } from "../_acp/client.js";
import type { AntigravityAuthMethod } from "./profile.js";
import {
  appendUsageTurn,
  mergeTallies,
  unpricedUsage,
  type RuntimePermissionLevel,
  type ThreadCatalogView,
  type UiModel,
  type UiModelBilling,
  type UiThreadUsage,
  type UsageTally,
  type UsageTurn,
} from "tau/host-extension";
import { AcpTurnTranslator, addUsage, type AcpPromptResponse, type AcpSessionUpdate, type AcpTurnOutcome } from "../_acp/events.js";
import { configOptionValues, type AcpConfigOption } from "../_acp/session.js";
import type { AcpContentBlock, AcpElicitationAnswer, AcpElicitationRequest, AcpInitializeResult, AcpPermissionRequest, AcpPermissionResponse, AcpSelectOption, AcpSessionSetup } from "../_acp/session.js";
import { modelProvider } from "../_acp/model-provider.js";
import { promptBlocks } from "../_acp/thread.js";
import { AcpThreadBackend, type AcpThreadBackendOptions, type AcpTurn } from "../_acp/thread-backend.js";
import { answerElicitation, modeForLevel, permissionDialog } from "./approvals.js";
import type { AntigravityRuntimeAdapter } from "./runtime-adapter.js";
import type { AntigravitySessionRecord, AntigravitySessionStore, AntigravityStoredModel } from "./session-store.js";
import { usageTurnsOf } from "../_acp/session-store.js";

/** What the backend needs of a live ACP session; `AntigravitySession` is the real one, tests script one. */
export interface AntigravitySessionLike {
  readonly closed: boolean;
  readonly sessionId: string | undefined;
  readonly modeId: string | undefined;
  readonly initialized?: AcpInitializeResult;
  readonly stderr: string;
  newSession(): Promise<AcpSessionSetup>;
  resumeSession(sessionId: string): Promise<AcpSessionSetup>;
  /** Clears the agent's own Google credentials; only the sign-out path uses it. */
  logout?(): Promise<void>;
  readonly configOptions?: readonly AcpConfigOption[];
  setConfigOption?(id: string, value: string): Promise<void>;
  modelOptions(): AcpSelectOption[];
  modeOptions(): AcpSelectOption[];
  currentModel(): string | undefined;
  setModel(modelId: string): Promise<void>;
  setMode(modeId: string): Promise<void>;
  prompt(blocks: readonly AcpContentBlock[], signal?: AbortSignal): Promise<AcpPromptResponse>;
  cancel(): Promise<void>;
  close(): Promise<void>;
}

export interface AntigravitySessionInput {
  threadId: string;
  cwd: string;
  /** False shakes hands without signing in, for a sign-out. */
  authenticate?: boolean;
  method?: AntigravityAuthMethod;
  /** Ends a session that is still signing in. */
  signal?: AbortSignal;
  onUpdate(update: AcpSessionUpdate): void;
  onPermission(request: AcpPermissionRequest): Promise<AcpPermissionResponse>;
  onElicitation?(request: AcpElicitationRequest): Promise<AcpElicitationAnswer>;
  onExit(error: Error | undefined): void;
}

export interface AntigravityThreadBackendOptions extends AcpThreadBackendOptions {
  adapter: AntigravityRuntimeAdapter;
  store: AntigravitySessionStore;
  /** Spawns and shakes hands with the agent; the backend creates or resumes the session itself. */
  openSession(input: AntigravitySessionInput): Promise<AntigravitySessionLike>;
  /** Fails if signed out and changes whenever a live session must reconnect. */
  requireLogin?(): number;
  onLoginRequired?(revision: number): Promise<void>;
  /** Models to list before a session exists. */
  cachedModels?(): Promise<AntigravityStoredModel[]>;
  /** What the agent offers this account, reported once a session exists so the next start knows it. */
  onModels?(models: readonly AntigravityStoredModel[]): void;
  projectName: string;
  branch?: string;
  /** Prices the thread's turns the way core prices every thread (API 1.12.0). */
  priceUsage?(tallies: readonly UsageTally[]): UiThreadUsage | undefined;
  /** How the sign-in in use pays, stamped on each turn so no other runtime's login decides it. */
  billing?(): UiModelBilling | undefined;
}

/** Google serves every model on Antigravity; one of Google's is this provider's. */
export const MODEL_PROVIDER = "google";

/** A model's provider: its maker's where the name tells (Claude on Antigravity is Anthropic's), else Google's. */
export function antigravityModelProvider(model: { id: string; name?: string }): string {
  return modelProvider(model, MODEL_PROVIDER);
}

/** Who a thread that kept only its total ran on. */
export function antigravityUsageOrigin(record: Pick<AntigravitySessionRecord, "model" | "observedModel">): { provider: string; model?: string } {
  const model = record.observedModel ?? record.model;
  return model ? { provider: antigravityModelProvider({ id: model }), model } : { provider: MODEL_PROVIDER };
}
const RESUME_MISSING = /\b(?:session|conversation)(?: id)?(?: ["'\w.-]+)? (?:not found|does not exist|is missing)|\b(?:unknown|missing|no such) (?:session|conversation)\b/iu;

function authRequired(error: unknown): boolean {
  return error instanceof AcpRequestError && error.code === -32000;
}

export { promptBlocks };

/** agy reports the thought_level select for the selected model only. */
function thoughtLevel(session: AntigravitySessionLike) {
  const option = session.configOptions?.find((item) => item.category === "thought_level" && item.type === "select");
  const values = [...new Set(configOptionValues(option).map((entry) => entry.value).filter(Boolean))];
  const current = typeof option?.currentValue === "string" && values.includes(option.currentValue) ? option.currentValue : undefined;
  return { option, values, current };
}

/**
 * Antigravity's complete thread owner: one ACP session per live thread,
 * created on the first turn and resumed by id after a restart
 * (`kits/_acp/thread-backend.ts` runs the turns). The agent's questions and
 * approvals go to the workbench.
 */
export class AntigravityThreadRuntimeBackend extends AcpThreadBackend<AntigravitySessionLike> {
  declare readonly kind: "antigravity";
  declare readonly runtimeAdapter: AntigravityRuntimeAdapter;
  private readonly agyStore: AntigravitySessionStore;
  private usage: UiThreadUsage = AcpTurnTranslator.emptyUsage();
  /** Each finished turn's tokens; `usage` is their running total. */
  private usageTurns: UsageTurn[] = [];
  private chosenModel?: string;
  private chosenEffort?: string;
  private readonly learned = new Map<string, string[]>();
  /** The model the thread last ran on, for the picker before a session exists. */
  private observedModel?: string;
  /** The account's models by id, so a thread can name its model without a live session. */
  private modelNames = new Map<string, string>();
  private appliedLevel?: RuntimePermissionLevel;
  private loginRevision?: number;

  constructor(threadId: string, cwd: string, private readonly options: AntigravityThreadBackendOptions) {
    super(threadId, cwd, "Antigravity", "antigravity", options.store, options);
    this.agyStore = options.store;
    this.capabilities = {
      ...this.capabilities,
      catalogWrite: {
        setModel: (_provider, id) => this.setModel(id),
        setThinkingLevel: (level) => this.setEffort(level),
      },
    };
  }

  async start(mode: "create" | "resume"): Promise<void> {
    const record = mode === "create"
      ? await this.agyStore.ensure(this.threadId, this.cwd)
      : await this.agyStore.get(this.threadId) ?? await this.agyStore.ensure(this.threadId, this.cwd);
    if (record.cwd !== this.cwd) throw new Error("Antigravity session belongs to another workspace.");
    this.restoreMessages(record.messages);
    this.acpSessionId = record.acpSessionId;
    this.title = record.title;
    this.titleSource = record.titleSource;
    if (record.usage) this.usage = { ...record.usage };
    this.usageTurns = usageTurnsOf(record, antigravityUsageOrigin(record));
    this.chosenModel = record.model;
    this.chosenEffort = record.effort;
    this.observedModel = record.observedModel;
    this.rememberModels(await this.options.cachedModels?.() ?? []);
  }

  private rememberModels(models: readonly AntigravityStoredModel[]): void {
    for (const model of models) {
      this.modelNames.set(model.value, model.name.trim() || model.value);
      if (model.efforts) this.learned.set(model.value, model.efforts);
    }
  }

  private observe(session: AntigravitySessionLike): void {
    if (session.closed) return;
    // A late notification from a signed-out session must not repopulate the next account.
    try {
      if (this.options.requireLogin?.() !== this.loginRevision) return;
    } catch { return; }
    const id = session.currentModel();
    const efforts = thoughtLevel(session).values;
    const models = session.modelOptions().map((model) => model.value === id && session.configOptions
      ? { ...model, efforts } : model);
    if (!models.length) return;
    this.rememberModels(models);
    this.options.onModels?.(models);
  }

  catalogView(): ThreadCatalogView {
    const live = this.liveSession();
    const current = live?.currentModel() ?? this.chosenModel ?? this.observedModel;
    const named = live?.modelOptions().find((option) => option.value === current) ?? (current ? { name: this.modelNames.get(current) } : undefined);
    const effort = live ? thoughtLevel(live) : undefined;
    const levels = effort?.values ?? (current ? this.learned.get(current) : undefined) ?? [];
    const tallies = mergeTallies(this.usageTurns);
    const usage = this.options.priceUsage ? this.options.priceUsage(tallies) : unpricedUsage(tallies);
    return {
      ...(current ? { model: { provider: this.providerOf(current, named?.name), id: current, name: named?.name ?? current } } : {}),
      thinkingLevel: effort?.current ?? (this.chosenEffort && levels.includes(this.chosenEffort) ? this.chosenEffort : "default"),
      thinkingLevels: levels.length && !live ? ["default", ...levels] : [...levels],
      allTools: [],
      ...(usage ? { usage } : {}),
      ...(this.contextUsage ? { contextUsage: { ...this.contextUsage } } : {}),
    };
  }

  async models(): Promise<UiModel[]> {
    const live = this.liveSession();
    const options = live ? live.modelOptions() : await this.options.cachedModels?.() ?? [];
    return options.map((option) => ({ provider: antigravityModelProvider({ id: option.value, name: option.name }), id: option.value, name: option.name.trim() || option.value }));
  }

  private providerOf(id: string, name = this.liveSession()?.modelOptions().find((option) => option.value === id)?.name ?? this.modelNames.get(id)): string {
    return antigravityModelProvider({ id, ...(name ? { name } : {}) });
  }

  private async setModel(id: string): Promise<void> {
    const live = this.liveSession();
    const previous = live?.currentModel() ?? this.chosenModel ?? this.observedModel;
    if (live) {
      await live.setModel(id);
      this.observe(live);
    }
    if (previous !== id) this.chosenEffort = undefined;
    this.chosenModel = id;
    await this.agyStore.setModel(this.threadId, this.cwd, id);
  }

  private async setEffort(level: string): Promise<void> {
    const live = this.liveSession();
    const current = this.chosenModel ?? this.observedModel;
    if (live) {
      const { option, values } = thoughtLevel(live);
      if (!option || !live.setConfigOption || !values.includes(level)) throw new Error("Antigravity does not offer this thinking level for the current model.");
      await live.setConfigOption(option.id, level);
      this.observe(live);
    } else if (level !== "default" && (!current || !this.learned.get(current)?.includes(level))) {
      throw new Error("Antigravity has not reported this thinking level for the selected model.");
    }
    this.chosenEffort = !live && level === "default" ? undefined : level;
    await this.agyStore.setEffort(this.threadId, this.cwd, this.chosenEffort);
  }

  protected override async ensureSession(): Promise<AntigravitySessionLike> {
    const revision = this.options.requireLogin?.();
    const live = this.liveSession();
    if (live && revision !== this.loginRevision) await live.close();
    this.loginRevision = revision;
    return super.ensureSession();
  }

  protected override async beforePrompt(live: AntigravitySessionLike): Promise<void> {
    await this.applyLevel(live);
    if (this.options.requireLogin?.() !== this.loginRevision) throw new Error("Antigravity sign-in changed. Send the message again.");
  }

  protected override async afterTurn(live: AntigravitySessionLike, turn: AcpTurn, outcome: AcpTurnOutcome): Promise<void> {
    this.usage = addUsage(this.usage, outcome.usage);
    // The agent reports a session's cost as a running sum; a turn's is what it grew by, or all of it in a new session.
    const reported = turn.translator.facts.sessionCostUsd;
    const before = this.sessionCostUsd ?? 0;
    const cost = reported === undefined ? 0 : reported >= before ? reported - before : reported;
    const model = (live.closed ? undefined : live.currentModel()) ?? this.chosenModel ?? this.observedModel;
    const billing = this.options.billing?.();
    const finished: UsageTurn = { provider: model ? this.providerOf(model) : MODEL_PROVIDER, ...(model ? { model } : {}), ...(billing ? { billing } : {}), ...outcome.usage, costUsd: cost, turns: 1, at: this.now() };
    this.usageTurns = appendUsageTurn(this.usageTurns, finished);
    await this.agyStore.recordUsage(this.threadId, this.cwd, this.usage, finished);
  }

  /** The live session, spawned on demand; the stored id is resumed once and a gone session started afresh. */
  protected async openSession(): Promise<AntigravitySessionLike> {
    const record = await this.agyStore.ensure(this.threadId, this.cwd);
    let session: AntigravitySessionLike | undefined;
    session = await this.options.openSession({
      threadId: this.threadId,
      cwd: this.cwd,
      onUpdate: (update) => {
        if (session && update.sessionUpdate === "config_option_update" && update["_meta"]?.isReplay !== true) this.observe(session);
        this.onUpdate(update);
      },
      onPermission: (request) => this.onPermission(request),
      onElicitation: (request) => answerElicitation(request, this.sessionAsk(session)),
      onExit: (error) => this.onExit(session, error),
    });
    try {
      if (record.acpSessionId) {
        try {
          await session.resumeSession(record.acpSessionId);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (authRequired(error) || !RESUME_MISSING.test(message)) throw error;
          this.report({ type: "notice", message: "Antigravity no longer has this conversation; a new one starts here.", level: "warning" });
          await this.agyStore.clearAcpSession(this.threadId, this.cwd);
          await session.newSession();
        }
      } else {
        await session.newSession();
      }
      if (session.sessionId) {
        this.acpSessionId = session.sessionId;
        await this.agyStore.setAcpSession(this.threadId, this.cwd, session.sessionId);
      }
      this.observe(session);
      const running = session.currentModel();
      if (running && running !== this.observedModel) {
        this.observedModel = running;
        await this.agyStore.setObservedModel(this.threadId, this.cwd, running);
      }
      if (this.chosenModel && session.modelOptions().some((option) => option.value === this.chosenModel)) {
        await session.setModel(this.chosenModel);
        this.observe(session);
      }
      if (this.chosenEffort) {
        const { option, values } = thoughtLevel(session);
        if (session.currentModel() === (this.chosenModel ?? record.observedModel) && option && session.setConfigOption && values.includes(this.chosenEffort)) {
          await session.setConfigOption(option.id, this.chosenEffort);
        } else {
          this.chosenEffort = undefined;
          await this.agyStore.setEffort(this.threadId, this.cwd, undefined);
        }
      }
      this.appliedLevel = undefined;
      await this.applyLevel(session);
    } catch (error) {
      await session.close().catch(() => undefined);
      if (authRequired(error)) {
        if (this.loginRevision !== undefined) await this.options.onLoginRequired?.(this.loginRevision);
        throw new Error("Sign in to Antigravity again in Settings → Runtimes. Your conversation is still saved.", { cause: error });
      }
      throw error;
    }
    return session;
  }

  /** The access level as a session mode, applied when it changed. */
  private async applyLevel(session: AntigravitySessionLike): Promise<void> {
    const level = this.permissionLevel();
    if ((level === "ask" || level === "auto") && !this.options.ask) throw new Error("Antigravity cannot ask for approvals on this machine; choose read-only or full access.");
    if (this.appliedLevel === level) return;
    const mode = modeForLevel(level, session.modeOptions());
    if (mode) await session.setMode(mode);
    this.appliedLevel = level;
  }

  private async onPermission(request: AcpPermissionRequest): Promise<AcpPermissionResponse> {
    const ask = this.options.ask;
    const dialog = permissionDialog(request);
    if (!ask || !dialog) return { outcome: { outcome: "cancelled" } };
    return dialog.answerFor(await ask(dialog.prompt));
  }
}
