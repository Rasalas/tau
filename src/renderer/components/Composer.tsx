import "./composer-controls.css";
import { useCompactForm } from "../use-layout-profile";

import { useClientEnvironment } from "../client-environment";
import { lazy, Suspense, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { AlarmClock, ArrowUp, ChevronDown, CornerUpRight, ListPlus, Lock, Image, Folder, Paperclip, Shrink, Sparkles, Terminal, Undo2, Zap } from "lucide-react";
import type {
  ExtensionUiPrompt,
  HostSnapshot,
  SubmissionResult,
  ThreadBackendKind,
  UiComposerCommand,
  UiContextUsage,
  UiModel,
  UiPromptAttachment,
  UiRuntimeBackend,
  UiSkillDraft,
} from "../../shared/contracts";
import { WorkbenchShellContext } from "../workbench-context";
import { ContextMeter, type ContextBreakdown } from "./ContextMeter";
import { Popover, AttachmentLightbox, ComposerMenuItem, ComposerMenuPopover, ComposerSendChooser, ExtensionPrompt, PlanSheet, QueueShelf, ThinkingMenu } from "../deferred-surfaces";
import type { SendChoice } from "./composer-send-choice";
import { tooltipProps } from "./ui/Tooltip";
import { contextChoices, formatTokens, modelKey, offeringKey } from "./model-offerings";
import { ProviderIconStack } from "./ProviderIconStack";
import { DEFAULT_RUNTIME, modelOnPlan } from "../runtime-marks";
import { usePreferences } from "../renderer-services-context";
import { useRuntimeCatalog, useRuntimeCatalogs } from "../use-runtime-catalog";
import { catalogLevels } from "../../workbench/runtime-catalog-store";
import { useComposerSpeed } from "./composer-speed";
import { useComposerSendMode } from "./composer-send-mode";
import { PromptSubmitContext, type PromptSubmitAction } from "./prompt-submit";
import { usePromptArrival } from "./use-prompt-arrival";
import { LazyFeatureBoundary } from "./LazyFeature";
import { Part, partName } from "../customization";
import { useHostCapabilities } from "../use-host-capabilities";
import { IMAGE_INPUT_UNAVAILABLE_MESSAGE } from "../../shared/thread-drop";
import { promptTakesFiles } from "../../shared/extension-prompt-options";
import {
  ComposerScopeStore,
  createDraftKey,
} from "../../workbench/composer-scope-store";
import { errorMessage } from "../../workbench/error-message";
import type { UiQueuedMessage } from "../../shared/contracts";
import { readComposerDraft, readComposerDraftState, writeComposerDraft, writeComposerDraftState } from "../../workbench/draft-store";
import { PromptHistory, loadStoredPromptHistory, saveStoredPromptHistory } from "../../workbench/prompt-history";
import { handleComposerReadlineKey } from "./useComposerReadline";
import { useComposerHistorySearch } from "./useComposerHistorySearch";
import { useComposerVim } from "./useComposerVim";
import {
  classifyComposerInput,
  useComposerSubmission,
  type ComposerDelivery,
} from "./useComposerSubmission";
import { useComposerAttachments, type ComposerAttachmentHandle } from "./useComposerAttachments";
import { useClientStorage } from "../client-storage-context";
import {
  type ComposerTrigger,
  type SelectedSkill,
  type ComposerArgMatch,
  skillName,
  composerTrigger,
  normalizeSkillInvocation,
  namesSelectedSkill,
  selectedSkillDraft,
  ComposerAutocompleteMenu,
} from "./ComposerAutocomplete";
import type { ChipLayerApi } from "./ComposerChipLayer";
import { plainChipText } from "./composer-chip-token";
import { ComposerFooterControls, type FooterBlock } from "./ComposerFooterControls";
import { composerEnter, enterChord, sendBlockReason, sendHint, sendShortcutFor } from "./composer-send-keys";
import { onScreenKeyboardShown, primaryPointerIsTouch } from "../touch-input";
import { useSendHold } from "./use-send-hold";
import { takePasteAsText } from "../paste-as-text";
import { isImeComposing } from "../keybindings";
import { THINKING_LABELS, carriedLevel } from "../thinking-levels";
import { modelDisplayName } from "../../shared/model-preferences";
import type { ComposerGateContext, ComposerGateContribution, ComposerInlineContext, ComposerSendMode, ComposerTriggerItem, ModelSelectionContribution } from "../extension-system";

export {
  type ComposerTrigger,
  type SelectedSkill,
  composerTrigger,
  normalizeSkillInvocation,
  selectedSkillDraft,
};

/** The runtime pick for a thread that does not exist yet. */
export interface ComposerRuntimeChoice {
  kind: ThreadBackendKind;
  backends: readonly UiRuntimeBackend[];
  onSelect(kind: ThreadBackendKind): void;
}

export interface ComposerControlHandle {
  openModelPicker(): void;
}

const noSubscribe = () => () => {};
const noVersion = () => 0;
const IMAGE_ACCEPT = "image/png,image/jpeg,image/gif,image/webp";
const NO_INLINES: readonly never[] = [];
const DRAFT_UNSAVED = "Draft not saved: this device's storage is full. It is lost if the app reloads before you send it.";
const NO_GATES: readonly ComposerGateContribution[] = [];
// The picker is its own chunk: nothing of it is drawn until it opens.
const ModelNotice = lazy(() => import("./ModelNotice").then((module) => ({ default: module.ModelNotice })));
const ModelPicker = lazy(() => import("./ModelPicker").then((module) => ({ default: module.ModelPicker })));
// Chips in the text load after the textarea is up, so the first key never waits for them.
const ComposerChipLayer = lazy(() => import("./ComposerChipLayer"));

/** A gate that asked: where the run stopped, and what finishes it. */
interface OpenGate {
  gate: ComposerGateContribution & { extensionId?: string; extensionName?: string };
  index: number;
  context: ComposerGateContext;
  proceed(): void;
  cancel?(): void;
}

const MAX_COMPOSER_HEIGHT = 220;

/** How a level reads in the footer, where it stands without the menu's heading. */
function thinkingLabel(level: string): string {
  return level === "off" ? "Thinking off" : THINKING_LABELS[level] ?? level;
}

export type SubmitResult = SubmissionResult;

export type { ComposerAttachmentHandle } from "./useComposerAttachments";

export function Composer({
  snapshot,
  floating,
  scopeStore,
  value,
  seed,
  draftStorageKey,
  queue,
  contextUsage,
  contextBreakdown,
  textareaRef,
  controlRef,
  attachmentRef,
  onChange,
  onSubmit,
  onAbort,
  onCancelQueued,
  onSteerQueued,
  queueHeld = false,
  queueResumeAt,
  onReturnQueued,
  onReorderQueue,
  onPlanQueued,
  onSetModel,
  onSetThinking,
  runtimeChoice,
  onNewThreadOnRuntime,
  prompt,
  promptsPending = 0,
  promptAgent,
  onAnswerPrompt,
  onCancelPrompt,
  onCompactContext,
  held = false,
  holdReason,
  onNotify,
  onOpenPromptEditor,
  onRunShellAction,
  newThread = false,
  lead,
  stopHint,
  notice,
}: {
  snapshot?: HostSnapshot;
  /** The sub-agent whose question this is, when a child thread asks on its parent's composer. */
  promptAgent?: string | undefined;
  scopeStore: ComposerScopeStore;
  value?: string;
  seed?: string;
  draftStorageKey?: string;
  queue: readonly UiQueuedMessage[];
  /** Over a stage the conversation left: one line to steer from (design 1b). */
  floating?: boolean | undefined;
  contextUsage?: UiContextUsage;
  contextBreakdown: ContextBreakdown;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  controlRef?: RefObject<ComposerControlHandle | null>;
  attachmentRef?: RefObject<ComposerAttachmentHandle | null>;
  onChange?(value: string): void;
  onSubmit(text?: string, attachments?: UiPromptAttachment[], delivery?: ComposerDelivery, skillDraft?: UiSkillDraft): Promise<SubmitResult>;
  onAbort(): void;
  onCancelQueued(id: string): void;
  /** Sends one queued message now, ahead of the rest of the queue. */
  onSteerQueued(id: string): void;
  /** A restart, a stop or a limit held the queue: nothing in its line leaves until the user sends. */
  queueHeld?: boolean;
  /** A usage limit's scheduled resume, which the queue waits for. */
  queueResumeAt?: number | undefined;
  /** Takes a queued message back into the composer to edit. */
  onReturnQueued?(id: string): void;
  onReorderQueue?(id: string, toIndex: number): void;
  /** Gives a waiting message another time. */
  onPlanQueued?(id: string, deliverAt: number): void;
  onSetModel(provider: string, id: string): void;
  onSetThinking(level: string): void;
  /** Offered while the composer targets a thread that does not exist yet. */
  runtimeChoice?: ComposerRuntimeChoice;
  /** Starts a new thread on another runtime, which an existing thread cannot change to; on `model` when one was chosen. `via` carries the thread over ("Continue in…"). */
  onNewThreadOnRuntime?(kind: ThreadBackendKind, model?: UiModel, via?: (kind: ThreadBackendKind) => void): void;
  prompt?: ExtensionUiPrompt;
  promptsPending?: number;
  /** `typed` is set when the answer came from the text field rather than a choice. */
  /** `attachments` are files the user sent with typed text, for a question that takes them. */
  onAnswerPrompt?(value: string | boolean, typed?: boolean, attachments?: UiPromptAttachment[]): void;
  onCancelPrompt?(): void;
  onCompactContext(): void;
  /** Submitting would go wrong now: an extension is changing the workspace, or the draft's runtime cannot start a thread. */
  held?: boolean;
  holdReason?: string;
  onNotify?(message: string, level?: "info" | "warning" | "error"): void;
  /** Opens the current draft in an external editor via workspace extension. */
  onOpenPromptEditor?(): void;
  /** Direct shell execution for `! <command>` inputs. */
  onRunShellAction?(command: string, includeInContext?: boolean): Promise<unknown>;
  /** The composer is a draft whose thread does not exist yet. */
  newThread?: boolean;
  /** Core's chips before the model, after the kits' `lead` controls (a draft's project). */
  lead?: ReactNode;
  /** What Stop's tooltip says when it ends more than the turn, e.g. a goal's next turn. */
  stopHint?: string;
  /** Why the thread stopped, drawn as a bar on top of the field. */
  notice?: ReactNode;
}) {
  const { readOnly } = useHostCapabilities();
  const preferences = usePreferences();
  const prefSnapshot = useSyncExternalStore(preferences.subscribe, preferences.getSnapshot, preferences.getSnapshot);
  const modelPreferences = prefSnapshot.modelPreferences[runtimeChoice?.kind ?? snapshot?.backendKind ?? DEFAULT_RUNTIME];
  // A draft's catalog must come from its chosen runtime, including legacy Pi snapshots.
  const draftOnOtherRuntime = runtimeChoice !== undefined && runtimeChoice.kind !== (snapshot?.backendKind ?? DEFAULT_RUNTIME);
  const dictation = useClientEnvironment().dictation;
  const DictationControl = dictation?.Control;
  const mobileComposer = useCompactForm("compact") === "single";
  const [attachmentMenu, setAttachmentMenu] = useState(false);
  const attachmentButton = useRef<HTMLButtonElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const [dictating, setDictating] = useState(false);
  const clientStorage = useClientStorage();
  const attachmentScope = createDraftKey(draftStorageKey);
  const subscribeToScope = useCallback((listener: () => void) => scopeStore.subscribe(attachmentScope, listener), [attachmentScope, scopeStore]);
  const readScope = useCallback(() => scopeStore.getSnapshot(attachmentScope), [attachmentScope, scopeStore]);
  const activeScopeSnapshot = useSyncExternalStore(subscribeToScope, readScope, readScope);
  const attachments = activeScopeSnapshot.attachments;
  const attachmentError = activeScopeSnapshot.error;
  const [caret, setCaret] = useState(0);
  const [commandCursor, setCommandCursor] = useState(0);
  const [commandMenuDismissed, setCommandMenuDismissed] = useState(false);
  // Escape closes the menu for that token until a new one starts, not until the next keystroke.
  const [escapedToken, setEscapedToken] = useState<string>();
  const [selectedSkills, setSelectedSkills] = useState<readonly SelectedSkill[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const chipInsertAt = useRef<number | undefined>(undefined);
  const [isExpanded, setIsExpanded] = useState(false);
  const text = value ?? activeScopeSnapshot.draft;
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    // The compact profile is applied after mount; do not pin the desktop's
    // initial minimum onto an empty mobile editor.
    if (!text) {
      textarea.style.height = "";
      textarea.style.overflowY = "hidden";
      return;
    }
    textarea.style.height = "auto";
    const contentHeight = textarea.scrollHeight;
    if (contentHeight <= 0) {
      textarea.style.height = "";
      return;
    }
    const currentMaxHeight = isExpanded ? 520 : MAX_COMPOSER_HEIGHT;
    textarea.style.height = `${Math.min(contentHeight, currentMaxHeight)}px`;
    textarea.style.overflowY = contentHeight > currentMaxHeight ? "auto" : "hidden";
  }, [isExpanded, text, textareaRef]);
  // Extensions contribute slash commands and the rest of the toolbar; outside
  // the workbench shell (tests, previews) there are none.
  const registry = useContext(WorkbenchShellContext)?.registry;
  useSyncExternalStore(registry?.subscribeRegistrations ?? noSubscribe, registry?.getRegistrationVersion ?? noVersion, noVersion);
  const runtimeCommands = snapshot?.composerCommands;
  const desktopCommands = registry?.getSlashCommands();
  const commands = useMemo<UiComposerCommand[]>(() => {
    const merged = [...(runtimeCommands ?? [])];
    for (const command of desktopCommands ?? []) {
      // The runtime's spelling wins so the menu never lists a name twice.
      if (merged.some((entry) => entry.source !== "skill" && entry.name === command.name)) continue;
      merged.push({ name: command.name, description: command.description, argumentHint: command.argumentHint, source: "extension" });
    }
    return merged;
  }, [desktopCommands, runtimeCommands]);
  const inlines = registry?.getComposerInlines() ?? NO_INLINES;
  const extensionTriggers = useMemo(() => {
    const byChar = new Map<string, NonNullable<(typeof inlines)[number]["triggers"]>[number]>();
    for (const inline of inlines) for (const entry of inline.triggers ?? []) if (!byChar.has(entry.char)) byChar.set(entry.char, entry);
    return byChar;
  }, [inlines]);
  const extensionChars = useMemo(() => [...extensionTriggers.keys()], [extensionTriggers]);
  // A runtime that loads every skill a message names takes `$skill` anywhere in the text.
  const multipleSkills = snapshot?.runtimeCapabilities?.multipleSkills === true;
  const skillNames = useMemo(() => multipleSkills ? commands.filter((command) => command.source === "skill").map(skillName) : undefined, [commands, multipleSkills]);
  const parsedTrigger = commandMenuDismissed ? undefined : composerTrigger(text, caret, extensionChars, skillNames);
  const trigger = parsedTrigger && `${parsedTrigger.kind}:${parsedTrigger.start}` === escapedToken ? undefined : parsedTrigger;
  const tokenEnded = parsedTrigger === undefined;
  useEffect(() => { if (tokenEnded) setEscapedToken(undefined); }, [tokenEnded]);
  const commandMatches = useMemo(() => {
    if (!trigger) return [];
    const query = trigger.query.toLowerCase();
    // Name matches outrank description matches so a typed prefix is never cut off by the cap.
    const rank = (command: UiComposerCommand) => {
      if (!query) return 0;
      const name = (command.source === "skill" ? skillName(command) : command.name).toLowerCase();
      if (name.startsWith(query)) return 0;
      if (name.includes(query) || command.name.toLowerCase().includes(query)) return 1;
      return command.description?.toLowerCase().includes(query) ? 2 : -1;
    };
    return commands
      .map((command, index) => ({ command, index, rank: trigger.kind === "$" && command.source !== "skill" ? -1 : rank(command) }))
      .filter((entry) => entry.rank >= 0)
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .slice(0, 10)
      .map((entry) => entry.command);
  }, [commands, trigger]);

  const shellContext = useContext(WorkbenchShellContext);
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  useEffect(() => {
    if (trigger?.kind !== "@") return;
    const documentSource = shellContext?.registry.getDocumentSource();
    if (!documentSource) return;
    let cancelled = false;
    const load = async () => {
      try {
        if (documentSource.listFiles) {
          const list = await documentSource.listFiles();
          if (!cancelled && list) setWorkspaceFiles(list);
        } else {
          const files = documentSource.getState().changes.files.map((f) => f.path);
          if (!cancelled) setWorkspaceFiles(files);
        }
      } catch {
        // ignore
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [shellContext, trigger?.kind]);

  const fileMatches = useMemo(() => {
    if (trigger?.kind !== "@") return [];
    const query = trigger.query.toLowerCase();
    return workspaceFiles
      .filter((path) => !query || path.toLowerCase().includes(query))
      .slice(0, 15);
  }, [trigger, workspaceFiles]);

  const argMatches = useMemo<ComposerArgMatch[]>(() => {
    if (trigger?.kind !== "arg") return [];
    const query = trigger.query.toLowerCase();
    if (trigger.command === "model" && !draftOnOtherRuntime) {
      const models = snapshot?.models ?? [];
      return models
        .filter((m) => !query || `${modelKey(m)} ${m.name} ${modelDisplayName(m, modelPreferences)}`.toLowerCase().includes(query))
        .slice(0, 10)
        .map((m) => {
          const id = modelKey(m);
          const name = modelDisplayName(m, modelPreferences);
          return { id, label: id, description: name !== m.id ? name : undefined };
        });
    }
    if (trigger.command === "thinking") {
      const levels = ["none", "low", "medium", "high", "max"];
      return levels
        .filter((l) => !query || l.startsWith(query))
        .map((l) => ({
          id: l,
          label: l,
          description: THINKING_LABELS[l] ?? l,
        }));
    }
    return [];
  }, [draftOnOtherRuntime, modelPreferences, snapshot?.models, trigger]);

  useEffect(() => setCommandCursor(0), [trigger?.kind, trigger?.query]);
  const appliedSeed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (value !== undefined || draftStorageKey === undefined) return;
    if (activeScopeSnapshot.draft === "") {
      const persisted = readComposerDraft(clientStorage, draftStorageKey);
      if (persisted) scopeStore.setDraft(attachmentScope, persisted);
    }
  // The scope key is the lifecycle boundary; draft changes must not reload
  // persisted text after the user intentionally clears the field.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attachmentScope, draftStorageKey, scopeStore, value]);
  useEffect(() => {
    if (seed !== undefined && value === undefined && seed !== appliedSeed.current) {
      appliedSeed.current = seed;
      scopeStore.setDraft(attachmentScope, seed);
    }
  }, [attachmentScope, scopeStore, seed, value]);
  const promptHistoryRef = useRef<PromptHistory>(null!);
  if (!promptHistoryRef.current) {
    promptHistoryRef.current = new PromptHistory({
      initialEntries: loadStoredPromptHistory(clientStorage),
    });
  }
  const recordPrompt = useCallback((promptText: string) => {
    if (!promptHistoryRef.current) return;
    promptHistoryRef.current.record(promptText);
    saveStoredPromptHistory(clientStorage, promptHistoryRef.current.getEntries());
  }, [clientStorage]);

  const chipLayer = useRef<ChipLayerApi | undefined>(undefined);
  // Warned once per run of refused writes; a later saved keystroke ends it and takes the warning down.
  const draftUnsaved = useRef<{ dismiss?(): void }>(undefined);
  const updateDraft = useCallback((edited: string) => {
    // An edit that cut into a chip (a Backspace, Vim's `x`, Readline's ctrl+w) takes the whole chip.
    const next = chipLayer.current?.repair(scopeStore.getSnapshot(attachmentScope).draft, edited)?.text ?? edited;
    scopeStore.setDraft(attachmentScope, next);
    const saved = writeComposerDraft(clientStorage, draftStorageKey, next);
    if (saved) { draftUnsaved.current?.dismiss?.(); draftUnsaved.current = undefined; }
    else if (!draftUnsaved.current) {
      const actions = shellContext?.actions;
      if (actions?.toast) draftUnsaved.current = actions.toast({ id: "composer.draft-unsaved", type: "warning", title: DRAFT_UNSAVED, timeoutMs: 0 });
      else { draftUnsaved.current = {}; onNotify?.(DRAFT_UNSAVED, "warning"); }
    }
    onChange?.(next);
    setSelectedSkills((current) => {
      const kept = current.filter((skill) => namesSelectedSkill(next, skill));
      return kept.length === current.length ? current : kept;
    });
  }, [attachmentScope, clientStorage, draftStorageKey, onChange, onNotify, scopeStore, shellContext?.actions]);

  const selectCommand = (command: UiComposerCommand) => {
    if (!trigger) return;
    const name = command.source === "skill" ? skillName(command) : command.name;
    const invocation = `${trigger.kind}${name}`;
    const next = `${text.slice(0, trigger.start)}${invocation} ${text.slice(trigger.end)}`;
    const nextCaret = trigger.start + invocation.length + 1;
    updateDraft(next);
    if (command.source === "skill" && command.skillCommand) {
      const picked = { name, invocation, command: command.skillCommand };
      setSelectedSkills((current) => multipleSkills ? [...current.filter((skill) => skill.name !== name), picked] : [picked]);
    } else {
      setSelectedSkills([]);
    }
    setCaret(nextCaret);
    setCommandMenuDismissed(true);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const selectFile = (filePath: string) => {
    if (!trigger) return;
    const invocation = `@${filePath}`;
    const next = `${text.slice(0, trigger.start)}${invocation} ${text.slice(trigger.end)}`;
    const nextCaret = trigger.start + invocation.length + 1;
    updateDraft(next);
    setCaret(nextCaret);
    setCommandMenuDismissed(true);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const selectExtension = (item: ComposerTriggerItem) => {
    if (trigger?.kind !== "extension" || !extensionTrigger) return;
    const next = `${text.slice(0, trigger.start)}${text.slice(trigger.end)}`;
    const nextCaret = trigger.start;
    chipInsertAt.current = nextCaret;
    updateDraft(next);
    setCaret(nextCaret);
    setCommandMenuDismissed(true);
    try { extensionTrigger.select(item, trigger.query, inlineContextRef.current); } catch (error) { onNotify?.(errorMessage(error), "error"); }
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const selectArg = (arg: ComposerArgMatch) => {
    if (!trigger || trigger.kind !== "arg") return;
    const next = `${text.slice(0, trigger.start)}${arg.id} ${text.slice(trigger.end)}`;
    const nextCaret = trigger.start + arg.id.length + 1;
    updateDraft(next);
    setCaret(nextCaret);
    setCommandMenuDismissed(true);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  };
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [reviewModel, setReviewModel] = useState("");
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const runtimeCatalogs = useRuntimeCatalogs(modelPickerOpen);
  const modelChipRef = useRef<HTMLButtonElement>(null);
  const thinkingChipRef = useRef<HTMLButtonElement>(null);
  // A choice that cost the thread its level or Fast says so above the composer, with Undo (K142, from D).
  const [adjusted, setAdjusted] = useState<{ parts: readonly string[]; undo(): void }>();
  const fastWatch = useRef<{ key: string; until: number; undo(): void }>(undefined);
  const frameRef = useRef<HTMLDivElement>(null);
  const modelChosenRef = useRef(false);
  const gates = registry?.getComposerGates?.() ?? NO_GATES;
  const gatesRef = useRef(gates);
  gatesRef.current = gates;
  const [openGate, setOpenGate] = useState<OpenGate>();
  // Runs the gates from `from` on; the first that asks holds the action until it is answered.
  const passGates = useCallback((context: ComposerGateContext, proceed: () => void, cancel?: () => void, from = 0) => {
    const list = gatesRef.current;
    for (let index = from; index < list.length; index += 1) {
      const gate = list[index];
      let asks = false;
      try { asks = gate.check(context); } catch (error) { console.error(`Composer gate ${gate.id} failed`, error); }
      if (asks) { setOpenGate({ gate, index, context, proceed, ...(cancel ? { cancel } : {}) }); return; }
    }
    proceed();
  }, []);
  // A model added to a new thread's model set passes the same gates as a model chosen alone.
  const modelSet = newThread ? registry?.getModelSelection?.() : undefined;
  const gatedModelSet = useMemo<ModelSelectionContribution | undefined>(() => modelSet && {
    id: modelSet.id,
    selected: () => modelSet.selected(),
    subscribe: (listener) => modelSet.subscribe(listener),
    reset: () => modelSet.reset(),
    toggle: (model, current, runtime, currentRuntime) => {
      const key = modelKey(model);
      const selected = modelSet.selected();
      if (selected.includes(key) || (runtime && selected.includes(`${runtime}::${key}`))) {
        modelSet.toggle(model, current, runtime, currentRuntime);
        return;
      }
      passGates(
        { action: "model", model, ...(runtime ? { runtime } : snapshot?.backendKind ? { runtime: snapshot.backendKind } : {}), ...(newThread ? { newThread: true } : {}), ...(snapshot ? { snapshot } : {}) },
        () => modelSet.toggle(model, current, runtime, currentRuntime),
      );
    },
  }, [modelSet, passGates, snapshot]);
  const [promptAction, setPromptAction] = useState<PromptSubmitAction>();
  const registerPromptSubmit = useCallback((action: PromptSubmitAction | undefined) => setPromptAction(action), []);
  // A ⌘↵-only action (a permission's Allow) stays out of Enter and the send button.
  const promptSubmit = promptAction?.mod ? undefined : promptAction;
  // A model binds a draft to the runtime that offers it: the visible catalog's, or the one it came from.
  const applyModel = (model: UiModel, runtime = snapshot?.backendKind) => {
    if (runtimeChoice && runtime && runtimeChoice.kind !== runtime) runtimeChoice.onSelect(runtime);
    onSetModel(model.provider, model.id);
  };
  /** `recentLevel` is a recent row's thinking level, put back with the model. */
  const chooseModel = (model: UiModel, from?: ThreadBackendKind, recentLevel?: string) => {
    const runtime = from ?? snapshot?.backendKind;
    // A thread keeps its runtime; another runtime's model means a thread of its own, carried over where a kit can.
    if (from && from !== snapshot?.backendKind && !runtimeChoice) {
      const carry = runtimeActions[0];
      onNewThreadOnRuntime?.(from, model, carry ? (kind) => carry.run(kind) : undefined);
      return;
    }
    let passed = false;
    passGates(
      { action: "model", model, ...(runtime ? { runtime } : {}), ...(newThread ? { newThread: true } : {}), ...(snapshot ? { snapshot } : {}) },
      () => {
        passed = true;
        const before = { model: snapshot?.model, level: snapshot?.thinkingLevel, runtime: runtimeChoice?.kind ?? snapshot?.backendKind };
        const wantLevel = recentLevel || before.level;
        const wasFast = speed.state?.fast === true && speed.state.available;
        // The picker records its own choices. A direct switch also belongs in Recent.
        if (!modelPickerOpen) preferences.noteModelUsed(offeringKey(runtime, model));
        applyModel(model, runtime);
        // The level carries over, or the next lower one the model has.
        const cached = runtimeCatalogs.get(runtime ?? DEFAULT_RUNTIME) ?? ownEntry;
        const levels = catalogLevels(cached?.status === "ready" ? cached.catalog : undefined, model);
        const parts: string[] = [];
        // Only a level that was chosen: a model without levels reports "off".
        if (wantLevel && levels.length > 0 && thinkingSelectionAvailable) {
          const next = carriedLevel(wantLevel, levels);
          onSetThinking(next);
          preferences.noteModelLevel(offeringKey(runtime, model), next);
          if (!recentLevel && before.level && next !== before.level) parts.push(`Thinking is ${thinkingLabel(next)} now: ${model.name} has no ${thinkingLabel(before.level)}.`);
        }
        const undo = () => {
          setAdjusted(undefined);
          fastWatch.current = undefined;
          if (before.model) applyModel(before.model, before.runtime);
          if (before.level) onSetThinking(before.level);
        };
        setAdjusted(parts.length ? { parts, undo } : undefined);
        fastWatch.current = wasFast ? { key: modelKey(model), until: Date.now() + 5000, undo } : undefined;
        // The popover hands focus back to its chip; with a model chosen, the prompt is next once it closes.
        modelChosenRef.current = true;
      },
      modelPickerOpen ? () => setModelPickerOpen(true) : undefined,
    );
    // A gate that asks takes the picker's place.
    if (!passed) setModelPickerOpen(false);
  };
  const closeModelPicker = () => {
    setReviewModel("");
    setModelPickerOpen(false);
    if (!modelChosenRef.current) return;
    modelChosenRef.current = false;
    requestAnimationFrame(() => textareaRef.current?.focus());
  };
  // Kits' actions with another runtime than an existing thread's ("Continue in…").
  const switchCommands = modelPickerOpen && !runtimeChoice ? registry?.getCommandsFor?.("runtime-switch") : undefined;
  const runtimeActions = useMemo(() => (switchCommands ?? []).flatMap((command) => shellContext?.actions ? [{
    id: command.id,
    label: command.label.replace(/…$/u, ""),
    run: (runtime: string) => { void command.run(shellContext.actions!, { runtime }); },
  }] : []), [shellContext?.actions, switchCommands]);
  const supportsImageInput = snapshot?.supportsImageInput ?? false;
  const streaming = Boolean(snapshot?.isStreaming);
  // An external runtime may pick model and reasoning itself; the pickers then only show what it reports.
  const runtimeOwnsModel = snapshot?.runtimeCapabilities?.ownsModelSelection === true;
  const modelSelectionAvailable = !runtimeOwnsModel && !draftOnOtherRuntime && (snapshot?.models.length ?? 0) > 0;
  const modelPickerAvailable = modelSelectionAvailable || runtimeChoice !== undefined;
  const fileAttachments = !draftOnOtherRuntime && snapshot?.runtimeCapabilities?.fileAttachments === true;
  const inlineContext = useMemo<ComposerInlineContext>(() => ({
    scope: attachmentScope,
    ...(snapshot ? { snapshot } : {}),
    fileAttachments,
    imageInput: supportsImageInput,
  }), [attachmentScope, fileAttachments, snapshot, supportsImageInput]);
  // Handlers read the context at the moment they run, not the render they were made in.
  const inlineContextRef = useRef(inlineContext);
  inlineContextRef.current = inlineContext;
  const subscribeInlines = useCallback((listener: () => void) => {
    const unsubscribers = inlines.map((inline) => inline.subscribe?.(listener));
    return () => { for (const unsubscribe of unsubscribers) unsubscribe?.(); };
  }, [inlines]);
  const readInlineContent = useCallback(
    // A chip is text: a contribution with chips has content when its tokens are in the draft.
    () => inlines.some((inline) => !inline.chips && inline.hasContent?.(attachmentScope) === true),
    [attachmentScope, inlines],
  );
  const inlineHasContent = useSyncExternalStore(subscribeInlines, readInlineContent, readInlineContent);
  const inlineTakesFiles = inlines.some((inline) => inline.takeFiles !== undefined);
  const takeFiles = useCallback((files: readonly File[]) => {
    let left = files;
    for (const inline of inlines) {
      if (!inline.takeFiles || left.length === 0) continue;
      try { left = inline.takeFiles(left, inlineContextRef.current); } catch (error) { onNotify?.(errorMessage(error), "error"); }
    }
    return left;
  }, [inlines, onNotify]);
  const takeInline = (take: (inline: (typeof inlines)[number]) => boolean | undefined): boolean => inlines.some((inline) => {
    try { return take(inline) === true; } catch (error) { onNotify?.(errorMessage(error), "error"); return false; }
  });
  const draftStates = useMemo(() => new Map(inlines.map((inline) => [inline.extensionId, {
    read: () => draftStorageKey === undefined ? undefined : readComposerDraftState(clientStorage, draftStorageKey, inline.extensionId),
    write: (state: unknown) => { if (draftStorageKey !== undefined) writeComposerDraftState(clientStorage, draftStorageKey, inline.extensionId, state); },
  }])), [clientStorage, draftStorageKey, inlines]);
  const extensionTrigger = trigger?.kind === "extension" && trigger.char ? extensionTriggers.get(trigger.char) : undefined;
  const [extensionMatches, setExtensionMatches] = useState<readonly ComposerTriggerItem[]>([]);
  const extensionQuery = extensionTrigger ? trigger?.query : undefined;
  useEffect(() => {
    if (!extensionTrigger || extensionQuery === undefined) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => extensionTrigger.search(extensionQuery, inlineContextRef.current))
      .then((items) => { if (!cancelled) setExtensionMatches(items.slice(0, 15)); }, () => { if (!cancelled) setExtensionMatches([]); });
    return () => { cancelled = true; };
  }, [extensionQuery, extensionTrigger]);
  useImperativeHandle(controlRef, () => ({
    openModelPicker: () => {
      if (modelPickerAvailable) setModelPickerOpen(true);
    },
  }), [controlRef, modelPickerAvailable]);

  useEffect(() => {
    const onEditorAction = (event: Event) => {
      const detail = (event as CustomEvent<{ type: "set" | "paste"; text: string }>).detail;
      if (!detail) return;
      if (detail.type === "set") {
        updateDraft(detail.text);
      } else if (detail.type === "paste") {
        updateDraft(text ? (text.endsWith("\n") ? text + detail.text : text + "\n" + detail.text) : detail.text);
      }
    };
    window.addEventListener("tau:composer-editor-action", onEditorAction);
    return () => window.removeEventListener("tau:composer-editor-action", onEditorAction);
  }, [text, updateDraft]);
  const thinkingSelectionAvailable = !runtimeOwnsModel && !draftOnOtherRuntime && (snapshot?.thinkingLevels.length ?? 0) > 1;
  const composerControls = registry?.getComposerControls() ?? [];
  const runtimeLabel = runtimeChoice?.backends.find((backend) => backend.kind === runtimeChoice.kind)?.label ?? runtimeChoice?.kind ?? "";
  const speed = useComposerSpeed(registry?.getComposerSpeeds?.(), draftOnOtherRuntime ? undefined : snapshot);
  // A new thread's draft still carries the snapshot of the thread it was opened from.
  const sendMode = useComposerSendMode(registry?.getComposerSendModes?.(), newThread || draftOnOtherRuntime || streaming || snapshot?.isCompacting ? undefined : snapshot);
  // The busy label follows the captured submission in its own draft scope.
  const [sendModeBusy, setSendModeBusy] = useState<{ scope: string; label: string; Icon?: ComposerSendMode["Icon"] }>();
  const sendModeBusyHere = sendModeBusy?.scope === attachmentScope && activeScopeSnapshot.submissionPending ? sendModeBusy : undefined;
  const [sendOptionsOpen, setSendOptionsOpen] = useState(false);
  const sendOptionsAnchor = useRef<HTMLDivElement>(null);
  // The send menu (design C2) opens on the choice its trigger stands for; Plan opens the sheet.
  const [chooser, setChooser] = useState<SendChoice>();
  const [planning, setPlanning] = useState(false);
  const sendButton = useRef<HTMLButtonElement>(null);
  // The context windows of the model in use: its `[1m]` twin and the like, with the catalog's sizes once asked.
  const inUse = modelSelectionAvailable ? snapshot?.model : undefined;
  const ownEntry = useRuntimeCatalog(inUse && !readOnly ? snapshot?.backendKind ?? DEFAULT_RUNTIME : undefined);
  const ownCatalog = ownEntry?.status === "ready" ? ownEntry.catalog : undefined;
  const hasModelNews = useMemo(() => ownCatalog?.models.some((m) =>
    m.provider === inUse?.provider && (m.id === inUse.id ? m.upgrade : m.availableSince)),
  [ownCatalog, inUse?.provider, inUse?.id]);
  const contexts = useMemo(() => contextChoices(snapshot?.models ?? [], inUse, ownCatalog?.models), [snapshot?.models, inUse, ownCatalog?.models]);
  const contextLabel = (tokens: number) => tokens ? formatTokens(tokens) : "Standard";
  const contextNow = contexts.find((choice) => choice.model.id === inUse?.id);
  useEffect(() => {
    const watch = fastWatch.current;
    const state = speed.state;
    if (!watch || !state || !snapshot?.model || modelKey(snapshot.model) !== watch.key) return;
    if (Date.now() > watch.until) { fastWatch.current = undefined; return; }
    if (state.fast && state.available) return;
    fastWatch.current = undefined;
    setAdjusted((shown) => ({ parts: [...shown?.parts ?? [], `Fast is off: ${state.reason ?? `${snapshot.model?.name} has no Fast tier`}.`], undo: watch.undo }));
  }, [snapshot?.model, speed.state]);
  useEffect(() => {
    if (!adjusted) return undefined;
    const timer = setTimeout(() => setAdjusted(undefined), 12_000);
    return () => clearTimeout(timer);
  }, [adjusted]);
  const { preview, setPreviewId, clearPreviewForScope, addFiles } = useComposerAttachments({
    scopeStore,
    scope: attachmentScope,
    attachments,
    supportsImageInput,
    resizeImages: prefSnapshot.resizeImages,
    attachmentRef,
    ...(inlineTakesFiles ? { takeFiles } : {}),
  });

  const { submit: submitPrompt, answer: answerWithDraft } = useComposerSubmission({
    scopeStore,
    scope: attachmentScope,
    draftStorageKey,
    clientStorage,
    documentSource: shellContext?.registry.getDocumentSource?.(),
    selectedSkills,
    multipleSkills,
    inlines,
    inlineContext,
    onSubmit,
    recordPrompt,
    clearPreviewForScope,
  });

  // A question takes the field only once the typing stops; the draft waits aside until it is answered.
  const arrival = usePromptArrival({ prompt, scope: attachmentScope, scopeStore, setDraft: updateDraft });
  const answerable = prompt && arrival.armed;
  // A question that takes typed text takes the files waiting in the composer with it.
  const answerHasFiles = Boolean(answerable && prompt && promptTakesFiles(prompt) && (attachments.length > 0 || inlineHasContent));
  const submitRef = useRef<(delivery?: ComposerDelivery, gated?: boolean, plain?: boolean) => void>(() => {});
  const hasDraft = text.trim().length > 0 || attachments.length > 0 || inlineHasContent;
  // The send menu and Plan belong to a thread that exists, outside a question and a kit's send mode.
  const canChoose = !newThread && !draftOnOtherRuntime && Boolean(snapshot) && !answerable && !readOnly && !(sendMode || sendModeBusyHere);
  // Why sending is held now: the button's tooltip says it, and a key pressed anyway gets it as a notice.
  const sendReason = held && holdReason ? holdReason : sendBlockReason({
    held,
    dictating,
    asking: arrival.waiting,
    busyLabel: sendModeBusyHere?.label,
    // An answer never waits for a prompt in flight: the prompt that asked may be the one still running.
    sending: activeScopeSnapshot.submissionPending && !answerable,
  });
  const explainBlocked = useCallback((reason: string) => {
    const actions = shellContext?.actions;
    // One id: a key held down replaces the notice instead of stacking them.
    if (actions?.toast) actions.toast({ id: "composer.send-blocked", title: reason });
    else onNotify?.(reason);
  }, [onNotify, shellContext?.actions]);
  // `plain` sends as usual, past a kit's send mode.
  const submitCurrent = useCallback((delivery?: ComposerDelivery, gated = false, plain = false) => {
    if (sendReason) {
      if (hasDraft) explainBlocked(sendReason);
      return;
    }
    // An answer's chips go along as its files; its text is the user's own words.
    const intent = classifyComposerInput({
      text: plainChipText(text, Boolean(answerable)),
      answerable: Boolean(answerable),
      answerFiles: answerHasFiles,
      promptActionAvailable: Boolean(promptSubmit && !promptSubmit.disabled),
      shellActionAvailable: onRunShellAction !== undefined,
      delivery,
    });
    switch (intent.kind) {
      case "noop":
        return;
      case "prompt-action":
        promptSubmit?.submit();
        return;
      case "prompt-answer":
        if (answerHasFiles) {
          answerWithDraft((answer, files) => onAnswerPrompt?.(answer, true, files));
          return;
        }
        onAnswerPrompt?.(intent.text, true);
        updateDraft("");
        return;
      case "shell":
        if (!onRunShellAction) return;
        updateDraft("");
        recordPrompt(intent.historyText);
        void onRunShellAction(intent.command, intent.includeInContext).catch((error) => {
          onNotify?.(errorMessage(error), "error");
        });
        return;
      case "prompt": {
        if (gated) {
          chipLayer.current?.dropOrphans(text);
          const mode = plain ? undefined : sendMode;
          if (!mode) {
            submitPrompt(intent.delivery);
            return;
          }
          const scope = attachmentScope;
          setSendModeBusy({ scope, label: mode.busyLabel ?? mode.label, ...(mode.Icon ? { Icon: mode.Icon } : {}) });
          submitPrompt(intent.delivery, async (capturedText = "", capturedAttachments = [], capturedDelivery, skillDraft) => {
            try {
              if (mode.submit) return await mode.submit(shellContext?.actions, { text: capturedText, attachments: capturedAttachments, ...(skillDraft ? { skillDraft } : {}) });
              await mode.beforeSend(shellContext?.actions);
              return await onSubmit(capturedText, capturedAttachments, capturedDelivery, skillDraft);
            } catch (error) {
              const message = errorMessage(error);
              onNotify?.(message, "error");
              return { accepted: false, message };
            } finally {
              setSendModeBusy((busy) => busy?.scope === scope ? undefined : busy);
            }
          });
          return;
        }
        const runtime = runtimeChoice?.kind ?? snapshot?.backendKind;
        const model = draftOnOtherRuntime ? undefined : snapshot?.model;
        passGates(
          { action: "prompt", ...(model ? { model } : {}), ...(runtime ? { runtime } : {}), ...(newThread ? { newThread: true } : {}), ...(snapshot ? { snapshot } : {}) },
          () => submitRef.current(delivery, true, plain),
        );
        return;
      }
    }
  }, [
    answerHasFiles,
    answerWithDraft,
    answerable,
    explainBlocked,
    hasDraft,
    onAnswerPrompt,
    onNotify,
    onSubmit,
    onRunShellAction,
    draftOnOtherRuntime,
    newThread,
    passGates,
    promptSubmit,
    recordPrompt,
    runtimeChoice?.kind,
    sendMode,
    sendReason,
    shellContext?.actions,
    attachmentScope,
    snapshot,
    submitPrompt,
    text,
    updateDraft,
  ]);
  submitRef.current = submitCurrent;
  const proceedGate = () => {
    if (!openGate) return;
    setOpenGate(undefined);
    passGates(openGate.context, openGate.proceed, openGate.cancel, openGate.index + 1);
  };
  const cancelGate = () => {
    if (!openGate) return;
    setOpenGate(undefined);
    openGate.cancel?.();
  };

  const handleDequeue = useCallback(() => {
    // A planned message keeps its time; ⌥↑ takes the next one that waits for the turn.
    const head = queue.find((entry) => entry.deliverAt === undefined);
    if (!head) return;
    onCancelQueued(head.id);
    const restored = head.text ? (text ? (text.endsWith("\n") ? text + head.text : text + "\n" + head.text) : head.text) : text;
    updateDraft(restored);
    setTimeout(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(restored.length, restored.length);
    }, 0);
  }, [queue, onCancelQueued, updateDraft, text, textareaRef]);

  const displayName = snapshot?.model && modelDisplayName(snapshot.model, modelPreferences);
  const isVimEnabled = Boolean(prefSnapshot.vimMode);
  // A touch screen's send button names no chord; which keyboard types decides what Enter does, when it is pressed.
  const [touchKeyboard] = useState(primaryPointerIsTouch);
  // Steering is the default; a kit may answer otherwise (Prompt Tools' "queue" setting).
  const streamingBase = registry?.streamingDelivery() ?? "steer";
  // A phone has no Plan button: a held send opens the send menu on what a tap does.
  // The keyboard folds as the menu opens and stays down once a choice is made.
  const sendHold = useSendHold(mobileComposer && canChoose && hasDraft && !held && !dictating && !arrival.waiting && !activeScopeSnapshot.submissionPending
    ? () => {
      textareaRef.current?.blur();
      setChooser(streaming ? (streamingBase === "steer" ? "steer" : "queue") : "send");
    }
    : undefined);
  const inlineKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { key, shiftKey, altKey, metaKey, ctrlKey, currentTarget } = event;
    const keyEvent = { key, shiftKey, altKey, metaKey, ctrlKey, text, selectionStart: currentTarget.selectionStart, selectionEnd: currentTarget.selectionEnd };
    const setText = (next: string) => {
      updateDraft(next);
      setCaret(next.length);
      setCommandMenuDismissed(true);
      requestAnimationFrame(() => textareaRef.current?.setSelectionRange(next.length, next.length));
    };
    return takeInline((inline) => inline.keyDown?.(keyEvent, { ...inlineContextRef.current, setText }));
  };

  const historySearch = useComposerHistorySearch({
    promptHistory: promptHistoryRef.current,
    text,
    updateDraft,
    setCaret,
    textareaRef,
  });

  const vim = useComposerVim({
    enabled: isVimEnabled,
    text,
    updateDraft,
    setCaret,
    textareaRef,
    onSubmit: () => submitCurrent(),
  });

  const attachAvailable = supportsImageInput || inlineTakesFiles;
  // A model without thinking levels shows none; a runtime that picks its own still says which.
  const thinkingLevel = thinkingSelectionAvailable || (runtimeOwnsModel && !draftOnOtherRuntime) ? snapshot?.thinkingLevel : undefined;
  const fastOn = speed.state?.fast === true && speed.state.available;
  const thinkingChoosable = thinkingSelectionAvailable || contexts.length > 1 || speed.state?.available === true;
  // "High · 1M ⚡" (T3): the level, the context window where there is a choice, Fast while it is on.
  const thinkingWords = [thinkingLevel ? thinkingLabel(thinkingLevel) : undefined, contextNow ? contextLabel(contextNow.tokens) : undefined].filter(Boolean).join(" · ")
    || (speed.state?.available ? (fastOn ? "Fast" : "Standard") : "");
  const thinkingSummary = <>{thinkingWords}{fastOn ? <Zap size={12} fill="currentColor" className="composer-fast" aria-label="Fast" /> : null}</>;
  const menuControls = composerControls.filter((control) => control.placement === "menu");
  const leadControls = composerControls.filter((control) => control.placement === "lead");
  const statusControls = composerControls.filter((control) => control.placement === "status");
  const menuShortcuts = composerControls.filter((control) => control.placement !== "lead" && control.placement !== "status").flatMap((control) => control.shortcuts ?? []);
  // Attachment, model and thinking stay visible; optional controls live in the menu.
  const contextPercent = contextUsage ? Math.round(Math.min(100, Math.max(0, contextUsage.percent))) : 0;
  const footerBlocks: FooterBlock[] = [
    ...(thinkingWords ? [{ id: "reasoning", pinned: !mobileComposer, menuOnly: mobileComposer, node: (
      <button
        ref={thinkingChipRef}
        className="runtime-chip composer-thinking-chip"
        data-composer-shortcut="composer.effort"
        disabled={!thinkingChoosable}
        {...tooltipProps(thinkingChoosable
          ? "Thinking, context window and speed"
          : runtimeOwnsModel ? "This runtime sets thinking itself." : "Thinking controls are unavailable.", { shortcut: thinkingChoosable ? registry?.keybindingLabel?.("composer.effort") : undefined })}
        aria-label={thinkingChoosable ? `Thinking: ${thinkingWords}${fastOn ? ", Fast" : ""}` : "Thinking controls unavailable"}
        aria-expanded={thinkingOpen}
        aria-haspopup="dialog"
        onClick={() => { if (thinkingChoosable) { setModelPickerOpen(false); setThinkingOpen((open) => !open); } }}
      >
        {/* No icon of its own in the row, so a narrow footer never folds the level away. */}
        <span className="composer-thinking-words">{thinkingSummary}{thinkingChoosable ? <ChevronDown size={12} className="chev" /> : null}</span>
      </button>
    ) }] : []),
    ...composerControls.filter((control) => control.placement === undefined || control.placement === "toolbar").map((control) => ({ id: control.id, menuOnly: true, node: (
      <Part name={partName("composer-control", control.id)} extensionId={control.extensionId}>
        <LazyFeatureBoundary
          label={control.id}
          extensionId={control.extensionId}
          extensionName={control.extensionName}
          registry={registry}
          onNotify={onNotify}
        >
          <control.Component snapshot={snapshot} actions={shellContext?.actions} />
        </LazyFeatureBoundary>
      </Part>
    ) })),
    ...(contextUsage ? [{
      id: "context",
      end: true,
      rank: 1,
      node: <ContextMeter usage={contextUsage} breakdown={contextBreakdown} onCompact={onCompactContext} />,
      menuNode: <ComposerMenuItem
        icon={<Shrink size={13} />}
        label="Compact context"
        detail={`${contextPercent}% of the context used`}
        onSelect={onCompactContext}
      />,
    }] : []),
  ];

  const attachmentControl = (
    <button
      type="button"
      ref={attachmentButton}
      className="runtime-chip composer-attach-chip"
      aria-expanded={mobileComposer ? attachmentMenu : undefined}
      aria-haspopup={mobileComposer ? "dialog" : undefined}
      aria-label="Attach files"
      disabled={!attachAvailable && !mobileComposer}
      {...tooltipProps(attachAvailable ? "Attach files" : IMAGE_INPUT_UNAVAILABLE_MESSAGE)}
      onClick={() => mobileComposer ? setAttachmentMenu((open) => !open) : fileInputRef.current?.click()}
    >
      <Paperclip size={mobileComposer ? 22 : 16} aria-hidden="true" />
    </button>
  );

  // The host refuses every send and change from a Read-only device (ADR 0024); say so instead of offering them.
  if (readOnly) {
    return (
      <footer className="composer-zone" data-keybinding-context="composer">
        <div className="composer-surface composer-read-only" role="note">
          <Lock size={14} aria-hidden="true" />
          <span>{prompt ? "The agent is waiting for an answer. " : ""}This device is paired Read only: it follows threads, and sending or changing them needs Full access.</span>
        </div>
      </footer>
    );
  }

  return (
    // `question`: the agent awaits an answer; a chord for the prompt field (Plan's Shift+Tab) stands back.
    <footer className="composer-zone" data-keybinding-context={prompt ? "composer question" : "composer"}>
      <div className="composer-surface" data-composer-surface="true">
      {/* What waits, as a tab over the composer (design G1); a question and the composer tuck over it. */}
      {queue.length > 0 && !newThread ? (
        <QueueShelf queue={queue} streaming={streaming} held={queueHeld} resumeAt={queueResumeAt} onSteer={onSteerQueued} onEdit={onReturnQueued ?? onCancelQueued} onRemove={onCancelQueued} onReorder={onReorderQueue} onPlan={onPlanQueued} />
      ) : null}
      {prompt ? (() => {
        // An extension that recognises the prompt draws it; core draws the four dialogs.
        const promptRenderer = registry?.getPromptRenderer(prompt);
        const Renderer = promptRenderer?.Component ?? ExtensionPrompt;
        return (
          <LazyFeatureBoundary
            label={prompt.id}
            extensionId={promptRenderer?.extensionId}
            extensionName={promptRenderer?.extensionName}
            registry={registry}
            onNotify={onNotify}
          >
            <PromptSubmitContext.Provider value={registerPromptSubmit}>
              <div className={`prompt-arrival ${arrival.waiting ? "waiting" : ""}`} inert={arrival.waiting}>
                <Renderer
                  prompt={prompt}
                  pending={promptsPending}
                  {...(snapshot?.model?.name ? { asker: snapshot.model.name } : {})}
                  agent={promptAgent}
                  onAnswer={(answer, typed) => { onAnswerPrompt?.(answer, typed); updateDraft(""); }}
                  onCancel={() => { onCancelPrompt?.(); updateDraft(""); }}
                />
              </div>
              {arrival.waiting ? <p className="prompt-arrival-note" role="status">The agent asks something. It opens once you stop typing, so your keys stay in your draft.</p>
                : arrival.stashed ? <p className="prompt-arrival-note" role="status">Your draft is set aside and comes back after the answer.</p> : null}
            </PromptSubmitContext.Provider>
          </LazyFeatureBoundary>
        );
      })() : null}
      {notice}
      {hasModelNews && inUse && ownCatalog && snapshot && !streaming && !prompt && !notice && !adjusted && !openGate && !queue.length && !activeScopeSnapshot.submissionPending ? (
        <Suspense fallback={null}>
          <ModelNotice current={inUse} live={snapshot.models} catalog={ownCatalog} settings={prefSnapshot}
            onSwitch={(model) => { chooseModel(model); closeModelPicker(); }}
            onReview={(id) => { setReviewModel(id); setModelPickerOpen(true); }} />
        </Suspense>
      ) : null}
      {adjusted ? (
        <div className="composer-adjusted" role="status">
          <span>{adjusted.parts.join(" ")}</span>
          <button type="button" onClick={adjusted.undo}><Undo2 size={13} aria-hidden />Undo</button>
        </div>
      ) : null}
      <div
        ref={frameRef}
        className={`composer-frame ${prompt ? "stacked" : ""} ${answerable ? "answering" : ""}`}
        onDragOver={(event) => {
          const { types } = event.dataTransfer;
          if (types.includes("Files") || inlines.some(({ drop }) => drop && types.includes(drop.mimeType))) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
          }
        }}
        onDrop={(event) => {
          const transfer = event.dataTransfer;
          if (takeInline(({ drop }) => drop && transfer.types.includes(drop.mimeType) && drop.take(transfer.getData(drop.mimeType), inlineContextRef.current))) {
            event.stopPropagation();
            textareaRef.current?.focus();
          } else if (transfer.files.length) void addFiles(transfer.files);
          else return;
          event.preventDefault();
        }}
        onPaste={(event) => {
          // Paste as Text: the clipboard's text as it is, no fold and no file.
          if (takePasteAsText()) return;
          if (event.clipboardData.files.length === 0) {
            const pasted = event.clipboardData.getData("text/plain");
            if (pasted && takeInline((inline) => inline.pasteText?.(pasted, inlineContextRef.current))) event.preventDefault();
            return;
          }
          event.preventDefault();
          void addFiles(event.clipboardData.files);
        }}
      >
        {inlines.map((inline) => inline.Component ? (
          <LazyFeatureBoundary
            key={inline.id}
            label={inline.id}
            extensionId={inline.extensionId}
            extensionName={inline.extensionName}
            registry={registry}
            onNotify={onNotify}
          >
            <inline.Component {...inlineContext} draftState={draftStates.get(inline.extensionId)!} />
          </LazyFeatureBoundary>
        ) : null)}
        {attachmentError ? <div className="composer-attachment-error" role="alert">{attachmentError}</div> : null}
        {trigger ? (
          <ComposerAutocompleteMenu
            trigger={trigger}
            cursor={commandCursor}
            commandMatches={commandMatches}
            fileMatches={fileMatches}
            argMatches={argMatches}
            onSelectCommand={selectCommand}
            onSelectFile={selectFile}
            onSelectArg={selectArg}
            extensionMatches={extensionMatches}
            extensionLabel={extensionTrigger?.label}
            onSelectExtension={selectExtension}
            onHover={setCommandCursor}
          />
        ) : null}
        {historySearch.isSearching ? (
          <div className="composer-history-search" role="status" aria-live="polite">
            <span>(reverse-i-search)`<strong>{historySearch.searchQuery}</strong>`:</span>
            <b>{historySearch.matchedPrompt ?? <i>failing search</i>}</b>
            <small>↵ accept · esc cancel · ctrl+r cycle</small>
          </div>
        ) : null}
        <textarea
          ref={textareaRef}
          rows={1}
          value={text}
          onChange={(event) => {
            if (promptHistoryRef.current.isNavigating) {
              promptHistoryRef.current.resetCursor();
            }
            updateDraft(event.target.value);
            setCaret(event.target.selectionStart);
            setCommandMenuDismissed(false);
          }}
          onClick={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyUp={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={(event) => {
            // IME keys still defer incoming questions.
            arrival.noteTyping();
            if (isImeComposing(event.nativeEvent)) return;
            if (historySearch.handleSearchKeyDown(event)) {
              return;
            }
            if (vim.handleVimKeyDown(event)) {
              return;
            }
            const totalMatches = trigger?.kind === "extension"
              ? extensionMatches.length
              : trigger?.kind === "@"
              ? fileMatches.length
              : trigger?.kind === "arg"
                ? argMatches.length
                : commandMatches.length;
            if (trigger && totalMatches > 0) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setCommandCursor((current) => (current + 1) % totalMatches);
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setCommandCursor((current) => (current - 1 + totalMatches) % totalMatches);
                return;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                if (trigger.kind === "extension") {
                  const item = extensionMatches[commandCursor];
                  if (item) selectExtension(item);
                } else if (trigger.kind === "@") {
                  const file = fileMatches[commandCursor];
                  if (file) selectFile(file);
                } else if (trigger.kind === "arg") {
                  const arg = argMatches[commandCursor];
                  if (arg) selectArg(arg);
                } else {
                  const command = commandMatches[commandCursor];
                  if (command) selectCommand(command);
                }
                return;
              }
            }
            if (trigger && event.key === "Escape") {
              event.preventDefault();
              setEscapedToken(`${trigger.kind}:${trigger.start}`);
              return;
            }
            if (!trigger && inlineKeyDown(event)) {
              event.preventDefault();
              return;
            }
            if (!trigger && event.key === "Escape" && !snapshot?.isStreaming) {
              textareaRef.current?.blur();
              (document.querySelector<HTMLElement>(".virtual-transcript") ?? document.querySelector<HTMLElement>(".transcript-viewport"))?.focus();
              return;
            }
            if (!trigger) {
              if (
                promptHistoryRef.current &&
                handleComposerReadlineKey(event, {
                  textareaRef,
                  text,
                  updateDraft,
                  setCaret,
                  promptHistory: promptHistoryRef.current,
                  onOpenPromptEditor,
                  onToggleExpanded: () => setIsExpanded((prev) => !prev),
                  onDequeue: handleDequeue,
                })
              ) {
                return;
              }
            }
            if (event.key === "Enter") {
              const now = event.metaKey || event.ctrlKey;
              if (now && answerable && promptAction?.mod && !hasDraft) {
                event.preventDefault();
                if (!promptAction.disabled && !held) promptAction.submit();
                return;
              }
              // ⌘⇧↵ (`thread.steerQueuedMessage`) sends the oldest queued message and leaves the draft;
              // ⌘↵ on an empty field does the same.
              const waiting = queue.find((entry) => entry.deliverAt === undefined);
              if (now && waiting && !answerable && (event.shiftKey || (!text.trim() && attachments.length === 0 && !inlineHasContent))) {
                event.preventDefault();
                onSteerQueued(waiting.id);
                return;
              }
              const shortcut = sendShortcutFor(prefSnapshot.sendShortcut, { touch: touchKeyboard, onScreen: onScreenKeyboardShown() });
              // On a thread the alternate chord opens the send menu on the other delivery; Enter there does it.
              if (canChoose && hasDraft && enterChord({ shift: event.shiftKey, mod: now, shortcut, text }) === "alternate") {
                event.preventDefault();
                setChooser(streaming ? (streamingBase === "steer" ? "queue" : "steer") : "send");
                return;
              }
              const enter = composerEnter({ shift: event.shiftKey, mod: now, shortcut, text, streaming, base: streamingBase });
              if (enter === "newline") return;
              event.preventDefault();
              submitCurrent(enter.delivery);
            }
          }}
          placeholder={
            answerable && prompt
              // A plain input's own hint; a renderer that draws the choices says it with them.
              ? (prompt.kind === "input" && !registry?.getPromptRenderer(prompt) ? prompt.placeholder : undefined) ?? "Answer in text…"
              : isVimEnabled && vim.vimMode === "normal"
                ? "Vim NORMAL mode — press 'i' to insert, ↵ to send"
                // Short, as in the design; the chords are in the send button's tooltip.
                : floating ? "Say something to the thread…" : streaming ? "Steer, or queue a follow-up…" : mobileComposer ? "Ask anything…" : "Ask anything, or hand it work…"
          }
        />
        <Suspense fallback={null}>
          <ComposerChipLayer
            apiRef={chipLayer}
            scope={attachmentScope}
            draftStorageKey={draftStorageKey}
            scopeStore={scopeStore}
            textareaRef={textareaRef}
            insertAt={chipInsertAt}
            updateDraft={updateDraft}
            setCaret={setCaret}
            selectedSkills={selectedSkills}
            onNotify={onNotify}
            onPreview={setPreviewId}
          />
        </Suspense>

        <div className="composer-toolbar">
          <ComposerFooterControls
            revision={`${text.trimStart().startsWith("!!") ? "silent-shell" : text.trimStart().startsWith("!") ? "shell" : ""}|${snapshot?.model?.name ?? ""}|${snapshot?.thinkingLevel ?? ""}`}
            leading={<>
              {mobileComposer ? attachmentControl : null}
              {leadControls.map((control) => (
                <Part key={control.id} name={partName("composer-control", control.id)} extensionId={control.extensionId}>
                  <LazyFeatureBoundary label={control.id} extensionId={control.extensionId} extensionName={control.extensionName} registry={registry} onNotify={onNotify}>
                    <control.Component snapshot={snapshot} actions={shellContext?.actions} />
                  </LazyFeatureBoundary>
                </Part>
              ))}
              {lead}
              {leadControls.length > 0 || lead ? <span className="composer-lead-rule" aria-hidden /> : null}
              {text.trimStart().startsWith("!") ? (
                <span className="runtime-chip shell-mode-chip" {...tooltipProps("Shell command mode")}>
                  <Terminal size={12} className="chip-icon" />
                  {text.trimStart().startsWith("!!") ? "Silent Shell" : "Shell"}
                </span>
              ) : null}
              <button
                ref={modelChipRef}
                className="runtime-chip composer-model-chip"
                aria-expanded={modelPickerOpen === true}
                aria-haspopup="dialog"
                disabled={!modelPickerAvailable}
                {...tooltipProps(modelSelectionAvailable
                  ? runtimeChoice ? "Select runtime and model" : "Select model"
                  : draftOnOtherRuntime ? `Change runtime or start with ${runtimeLabel}'s default model.`
                    : runtimeOwnsModel ? "This runtime selects its own model." : "No models are available for this runtime.", { shortcut: registry?.keybindingLabel?.("runtime.model") })}
                aria-label={modelSelectionAvailable
                  ? `${runtimeChoice ? "Select runtime and model" : "Select model"}: ${displayName ?? "current model"}`
                  : runtimeChoice ? `Select runtime and model: ${runtimeLabel}` : "Model selection unavailable"}
                onClick={() => { if (modelPickerAvailable) setModelPickerOpen((open) => !open); }}
              >
                {snapshot?.model && !draftOnOtherRuntime
                  ? <ProviderIconStack modelProvider={snapshot.model.provider} runtimeProvider={runtimeChoice?.kind ?? snapshot.backendKind ?? DEFAULT_RUNTIME} plan={modelOnPlan(snapshot.model)} modelName={snapshot.model.name} className="chip-icon" />
                  : runtimeChoice
                    ? <ProviderIconStack runtimeProvider={runtimeChoice.kind} className="chip-icon" />
                    : <Sparkles size={13} className="accent" />}
                <span className="runtime-chip-label">{draftOnOtherRuntime
                  ? "default model"
                  : displayName ?? (runtimeOwnsModel ? "runtime model" : "select model")}</span>
                {modelPickerAvailable ? <ChevronDown size={12} className="chev" /> : null}
              </button>
            </>}
            blocks={mobileComposer ? [] : footerBlocks}
            status={statusControls.length > 0 ? statusControls.map((control) => (
              <Part key={control.id} name={partName("composer-control", control.id)} extensionId={control.extensionId}>
                <LazyFeatureBoundary label={control.id} extensionId={control.extensionId} extensionName={control.extensionName} registry={registry} onNotify={onNotify}>
                  <control.Component snapshot={snapshot} actions={shellContext?.actions} />
                </LazyFeatureBoundary>
              </Part>
            )) : undefined}
            menu={!mobileComposer && menuControls.length > 0 ? menuControls.map((control) => (
              <Part key={control.id} name={partName("composer-control", control.id)} extensionId={control.extensionId}>
                <LazyFeatureBoundary
                  label={control.id}
                  extensionId={control.extensionId}
                  extensionName={control.extensionName}
                  registry={registry}
                  onNotify={onNotify}
                >
                  <control.Component snapshot={snapshot} actions={shellContext?.actions} />
                </LazyFeatureBoundary>
              </Part>
            )) : undefined}
            menuShortcuts={menuShortcuts}
          />

          {isVimEnabled ? (
            <span className={`vim-badge ${vim.vimMode}`}>
              {vim.vimMode === "normal" ? "NORMAL" : "INSERT"}
            </span>
          ) : null}

          {attachmentMenu ? <Popover anchor={attachmentButton} side="top" align="start" label="Add attachments" onClose={() => setAttachmentMenu(false)} className="mobile-attachment-menu">
            <button disabled={!attachAvailable} onClick={() => { setAttachmentMenu(false); photoInput.current?.click(); }}><Image size={22} />Photo Library</button>
            <button disabled={!attachAvailable} onClick={() => { setAttachmentMenu(false); fileInputRef.current?.click(); }}><Folder size={22} />Choose Files</button>
          </Popover> : null}
          <input ref={photoInput} className="attachment-input" type="file" tabIndex={-1} aria-label="Choose photos" accept={IMAGE_ACCEPT} multiple onChange={(event) => { if (event.target.files) void addFiles(event.target.files); event.target.value = ""; }} />
          <input
            ref={fileInputRef}
            className="attachment-input"
            aria-label="Choose attachment files"
            type="file"
            tabIndex={-1}
            disabled={!attachAvailable}
            accept={inlineTakesFiles ? undefined : IMAGE_ACCEPT}
            multiple
            onChange={(event) => {
              if (event.target.files) void addFiles(event.target.files);
              event.target.value = "";
            }}
          />

          {dictation && DictationControl ? <DictationControl key={attachmentScope} port={dictation.port} text={text} inputRef={textareaRef} updateDraft={updateDraft} onActiveChange={setDictating} /> : null}

          {!mobileComposer ? attachmentControl : null}

          {/* Plan, then Stop while a turn runs, then Send: round, as the composer's corners (design C2). */}
          {canChoose && !mobileComposer ? (
            <button
              type="button"
              className={`composer-plan-button${chooser ? " open" : ""}`}
              aria-label="Queue or plan"
              aria-haspopup="menu"
              aria-expanded={chooser !== undefined}
              {...tooltipProps(streaming ? "Steer, queue or plan" : "Send now or plan", { shortcut: prefSnapshot.sendShortcut === "mod-enter" ? "⌘⇧↵" : "⌘↵" })}
              onClick={() => setChooser((open) => open ? undefined : "plan")}
            >
              <AlarmClock size={14} aria-hidden="true" />
              <ChevronDown size={12} aria-hidden="true" />
            </button>
          ) : null}
          {streaming ? (
            <button className={`send-button stop${answerable ? " answering" : ""}`} {...tooltipProps(stopHint ?? "Stop the run", { shortcut: registry?.keybindingLabel?.("runtime.abort") })} aria-label={stopHint ?? "Stop the run"} onClick={onAbort}><i /><span>Stop</span></button>
          ) : null}
          {(() => {
            // A kit's send mode words the button and offers the plain send beside it.
            if (answerable || !(sendMode || sendModeBusyHere)) return null;
            const Icon = sendModeBusyHere?.Icon ?? sendMode?.Icon;
            const label = sendModeBusyHere?.label ?? sendMode?.label ?? "";
            const blocked = Boolean(sendReason) || !hasDraft;
            const options = sendModeBusyHere ? [] : sendMode?.options ?? [];
            return (
              <div ref={sendOptionsAnchor} className={`send-split${options.length > 0 ? " with-options" : ""}`}>
                <button
                  className="send-button send-mode"
                  // Its words drop first when the footer row has no room left (ComposerFooterControls).
                  data-composer-trailing=""
                  aria-label={label}
                  {...tooltipProps(sendReason ?? sendMode?.title ?? label)}
                  aria-busy={Boolean(sendModeBusyHere) || activeScopeSnapshot.submissionPending}
                  disabled={blocked || Boolean(sendModeBusyHere)}
                  onClick={() => submitCurrent()}
                >
                  {Icon ? <Icon size={14} aria-hidden="true" /> : null}
                  <span className="send-mode-label">{label}</span>
                </button>
                {options.length > 0 ? (
                  <button
                    className="send-button send-mode-options"
                    aria-label="Send options"
                    aria-haspopup="menu"
                    aria-expanded={sendOptionsOpen}
                    {...tooltipProps(sendReason ?? "Send options")}
                    disabled={blocked}
                    onClick={() => setSendOptionsOpen((open) => !open)}
                  >
                    <ChevronDown size={14} />
                  </button>
                ) : null}
              </div>
            );
          })()}
          {(() => {
            if (!answerable && (sendMode || sendModeBusyHere)) return null;
            // One send button, always there: it answers, steers or queues, or sends; with nothing to send it rests.
            const typedAnswer = answerable && (Boolean(plainChipText(text, true).trim()) || (answerHasFiles && !(promptSubmit && !promptSubmit.disabled)));
            const { label, hint } = answerable
              ? { label: typedAnswer ? "Send answer" : promptSubmit?.label ?? "Send answer", hint: undefined }
              : sendHint(prefSnapshot.sendShortcut ?? "enter", streaming, streamingBase, touchKeyboard, canChoose);
            const unanswered = answerable && !typedAnswer && (promptSubmit?.disabled ?? true);
            // Sending, queueing and steering look different: a ring while the message goes out, a list for the queue, a turn for a steer.
            const SendIcon = !streaming || answerable ? ArrowUp : streamingBase === "steer" ? CornerUpRight : ListPlus;
            return (
              <button
                ref={sendButton}
                className="send-button"
                {...tooltipProps(sendReason ?? (unanswered ? "Pick an answer, or type one." : undefined) ?? hint ?? label)}
                aria-label={label}
                aria-busy={activeScopeSnapshot.submissionPending}
                disabled={held || dictating || (answerable
                  ? !typedAnswer && (promptSubmit?.disabled ?? true)
                  : arrival.waiting || activeScopeSnapshot.submissionPending || !hasDraft)}
                {...sendHold.props}
                onClick={() => {
                  if (sendHold.consumed()) return;
                  if (answerable && !typedAnswer) promptSubmit?.submit();
                  else submitCurrent(streaming && !answerable ? streamingBase : undefined);
                }}
              >
                {activeScopeSnapshot.submissionPending && !answerable
                  ? <span className="spinner spinner-sm tone-current" aria-hidden="true" />
                  : <SendIcon size={16} aria-hidden="true" />}
              </button>
            );
          })()}
        </div>
      </div>

      {preview ? (
        <AttachmentLightbox
          images={attachments.map((attachment) => ({ key: String(attachment.id), src: attachment.previewUrl, alt: attachment.name, label: attachment.name }))}
          index={attachments.indexOf(preview)}
          origin="not sent yet"
          onClose={() => setPreviewId(undefined)}
        />
      ) : null}

      {modelPickerOpen ? (
        <Suspense fallback={null}>
          <ModelPicker
            initialQuery={reviewModel}
            models={runtimeOwnsModel ? [] : snapshot?.models ?? []}
            activeKey={snapshot?.model && !draftOnOtherRuntime ? modelKey(snapshot.model) : undefined}
            onSelect={chooseModel}
            onClose={closeModelPicker}
            runtime={runtimeChoice?.kind ?? snapshot?.backendKind}
            catalogRuntime={snapshot?.backendKind}
            runtimeBackends={runtimeChoice?.backends ?? snapshot?.runtimeBackends}
            catalogs={runtimeCatalogs}
            onSelectRuntime={runtimeChoice?.onSelect}
            onNewThreadOnRuntime={onNewThreadOnRuntime}
            runtimeActions={runtimeActions}
            badges={registry?.getModelBadges?.()}
            multiSelect={gatedModelSet}
            extraSettings={mobileComposer ? <>
            {footerBlocks.filter((block) => block.id !== "reasoning").map((block) => <div key={block.id}>{block.menuNode ?? block.node}</div>)}
            {menuControls.map((control) => <Part key={control.id} name={partName("composer-control", control.id)} extensionId={control.extensionId}><LazyFeatureBoundary label={control.id} extensionId={control.extensionId} extensionName={control.extensionName} registry={registry} onNotify={onNotify}><control.Component snapshot={snapshot} actions={shellContext?.actions} /></LazyFeatureBoundary></Part>)}
            </> : undefined}
            {...(thinkingChoosable ? { thinkingSummary, onOpenThinking: () => { setModelPickerOpen(false); setThinkingOpen(true); } } : {})}
            anchor={modelChipRef}
            placeAgainst={frameRef}
          />
        </Suspense>
      ) : null}
      {thinkingOpen && thinkingChoosable ? (
        <ThinkingMenu
          anchor={thinkingChipRef.current ? thinkingChipRef : modelChipRef}
          sheet={document.body.dataset.profile === "compact" && window.innerWidth < 700}
          snapshot={snapshot}
          levels={thinkingSelectionAvailable ? snapshot?.thinkingLevels ?? [] : []}
          ownsThinking={runtimeOwnsModel}
          onLevel={(level) => {
            onSetThinking(level);
            // Kept with the model's entry in "Recent".
            if (snapshot?.model) preferences.noteModelLevel(offeringKey(runtimeChoice?.kind ?? snapshot.backendKind, snapshot.model), level);
          }}
          contexts={contexts}
          onContext={(twin) => { if (twin.id !== inUse?.id) chooseModel(twin); }}
          speed={speed.state}
          onSpeed={speed.set}
          keys={{ open: registry?.keybindingLabel?.("composer.effort"), cycle: registry?.keybindingLabel?.("runtime.cycle-thinking") }}
          onClose={() => setThinkingOpen(false)}
        />
      ) : null}
      {chooser && canChoose ? (
        <ComposerSendChooser
          anchor={sendButton}
          streaming={streaming}
          initial={chooser}
          sheet={mobileComposer}
          disabledReason={sendReason ?? (hasDraft ? undefined : "Write a message first.")}
          onClose={() => setChooser(undefined)}
          onChoose={(choice) => {
            setChooser(undefined);
            if (choice === "plan") setPlanning(true);
            else submitCurrent(choice === "steer" ? "steer" : choice === "queue" ? "followUp" : undefined);
          }}
        />
      ) : null}
      {planning && snapshot ? (
        <PlanSheet
          draft={{ text: plainChipText(text, false), attachments: attachments.length }}
          snapshot={snapshot}
          planners={registry?.getComposerPlanners?.() ?? []}
          actions={shellContext?.actions}
          sheet={mobileComposer}
          // Focus would bring a phone's keyboard back over the thread.
          onClose={() => { setPlanning(false); if (!mobileComposer) textareaRef.current?.focus(); }}
          onPlan={(at) => { setPlanning(false); submitCurrent({ deliverAt: at }); }}
          onPlanned={(summary) => { setPlanning(false); updateDraft(""); onNotify?.(`Planned: ${summary}.`, "info"); }}
        />
      ) : null}
      {sendOptionsOpen && sendMode?.options?.length && !sendModeBusyHere ? (
        <ComposerMenuPopover anchor={sendOptionsAnchor} label="Send options" className="composer-overflow composer-send-options" align="end" onClose={() => setSendOptionsOpen(false)}>
          {sendMode.options.map((option) => (
            <ComposerMenuItem
              key={option.id}
              label={option.label}
              {...(option.detail ? { detail: option.detail } : {})}
              disabled={option.send === true && (held || dictating || arrival.waiting || activeScopeSnapshot.submissionPending || !hasDraft)}
              onSelect={() => {
                option.run?.();
                if (option.send) submitCurrent(undefined, false, true);
              }}
            />
          ))}
        </ComposerMenuPopover>
      ) : null}
      {openGate ? (
        <div className="palette-backdrop composer-gate" onMouseDown={cancelGate} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); cancelGate(); } }}>
          <div className="composer-gate-frame" onMouseDown={(event) => event.stopPropagation()}>
            <LazyFeatureBoundary
              label={openGate.gate.id}
              extensionId={openGate.gate.extensionId}
              extensionName={openGate.gate.extensionName}
              registry={registry}
              onNotify={onNotify}
              onError={cancelGate}
            >
              <openGate.gate.Component context={openGate.context} proceed={proceedGate} cancel={cancelGate} />
            </LazyFeatureBoundary>
          </div>
        </div>
      ) : null}

      {composerControls.filter((control) => control.placement === "footer").map((control) => (
        <LazyFeatureBoundary
          key={control.id}
          label={control.id}
          extensionId={control.extensionId}
          extensionName={control.extensionName}
          registry={registry}
          onNotify={onNotify}
        >
          <control.Component snapshot={snapshot} actions={shellContext?.actions} />
        </LazyFeatureBoundary>
      ))}
      </div>
    </footer>
  );
}
