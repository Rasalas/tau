// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { UiModel, UiRuntimeBackend } from "../../shared/contracts";
import { ModelPicker, type RuntimeAction } from "./ModelPicker";
import { PreferencesStore } from "../preferences";
import { TestProviders } from "../test-support/test-providers";
import { declareRuntimeMarks } from "../runtime-marks";
import { BUNDLED_RUNTIME_MARKS } from "../test-support/runtime-marks";
import { setHostClient } from "../host-client-context";
import type { HostClient } from "../../workbench/host-client";
import type { RuntimeCatalogEntry } from "../../workbench/runtime-catalog-store";

beforeAll(() => declareRuntimeMarks(BUNDLED_RUNTIME_MARKS));
afterAll(() => declareRuntimeMarks([]));
afterEach(cleanup);

const models: UiModel[] = [
  { provider: "anthropic", id: "claude-fable-5-1", name: "Claude Fable 5.1", login: "subscription" },
  { provider: "anthropic", id: "claude-opus-5", name: "Claude Opus 5" },
  { provider: "anthropic", id: "claude-opus-4-1", name: "Claude Opus 4.1" },
  { provider: "anthropic", id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
  { provider: "openai-codex", id: "gpt-5.6-sol", name: "GPT-5.6 Sol", billing: "subscription" },
  { provider: "openai", id: "gpt-5.6-sol", name: "GPT-5.6 Sol", billing: "api-key", price: { input: 5, output: 30 } },
];
const luna = { provider: "openai", id: "gpt-5.6-luna", name: "GPT-5.6 Luna", billing: "subscription" as const, price: { input: 0.2, output: 1.2 }, contextWindow: 400_000 };
const solCodex = { provider: "openai", id: "gpt-5.6-sol", name: "GPT-5.6-Sol", billing: "subscription" as const, contextWindow: 272_000 };
const backends: UiRuntimeBackend[] = [
  { kind: "pi", label: "Pi" },
  { kind: "claude-code", label: "Claude Code", homeProviders: ["anthropic"] },
  { kind: "antigravity", label: "Antigravity", homeProviders: ["google"] },
  { kind: "codex", label: "Codex", homeProviders: ["openai"] },
];
const cached = (entries: Array<[string, RuntimeCatalogEntry]>) => new Map(entries);
const codexReady = (list: UiModel[] = [luna, solCodex]): [string, RuntimeCatalogEntry] => ["codex", { status: "ready", catalog: { kind: "codex", models: list, thinkingLevels: {} } }];
const notInstalled: [string, RuntimeCatalogEntry] = ["claude-code", { status: "unavailable", reason: "not-installed" }];

function renderPicker(options: {
  runtime?: string;
  preferences?: PreferencesStore;
  onSelect?: (model: UiModel, runtime?: string) => void;
  catalogRuntime?: string;
  catalogs?: ReadonlyMap<string, RuntimeCatalogEntry>;
  runtimeBackends?: UiRuntimeBackend[];
  onSelectRuntime?: (kind: string) => void;
  onNewThreadOnRuntime?: (kind: string, model?: UiModel) => void;
  runtimeActions?: RuntimeAction[];
  activeKey?: string;
  list?: UiModel[];
  onClose?: () => void;
  onOpenSettings?: (kind: string, part: "runtime" | "models" | "providers") => void;
  onOpenThinking?: () => void;
} = {}) {
  const onSelect = options.onSelect ?? vi.fn();
  render(<TestProviders preferences={options.preferences}>
    <ModelPicker
      models={options.list ?? models}
      activeKey={options.activeKey}
      onSelect={onSelect}
      onClose={options.onClose ?? (() => {})}
      anchor={{ current: null }}
      onOpenSettings={options.onOpenSettings}
      runtime={options.runtime}
      catalogRuntime={options.catalogRuntime}
      runtimeBackends={options.runtimeBackends}
      catalogs={options.catalogs}
      onSelectRuntime={options.onSelectRuntime}
      onNewThreadOnRuntime={options.onNewThreadOnRuntime}
      runtimeActions={options.runtimeActions}
      thinkingSummary="High · 1M"
      onOpenThinking={options.onOpenThinking}
    />
  </TestProviders>);
  return onSelect;
}

const search = () => screen.getByRole("combobox", { name: "Search models" });
const rail = () => within(screen.getByRole("navigation", { name: "Providers" })).getAllByRole("button").map((button) => button.getAttribute("aria-label"));
const railButton = (label: string) => within(screen.getByRole("navigation", { name: "Providers" })).getByRole("button", { name: new RegExp(`^${label}`, "u") });
const optionNames = () => screen.queryAllByRole("option").map((option) => option.getAttribute("aria-label"));
const pills = () => [...screen.getByRole("radiogroup", { name: /^Runs with/u }).querySelectorAll("button")].map((button) => `${button.textContent}${button.getAttribute("aria-checked") === "true" ? " ✓" : ""}`);
const pill = (name: string) => within(screen.getByRole("radiogroup", { name: /^Runs with/u })).getByRole("radio", { name });
const highlightedFacts = () => document.querySelector(".model-row.selected .model-facts")?.textContent ?? "";

describe("model display names", () => {
  it("keeps a renamed offering searchable by its model ID", () => {
    const preferences = new PreferencesStore();
    preferences.setModelPreferences("codex", { names: { "openai/gpt-5.6-sol": "Quick" } });
    renderPicker({ preferences, runtime: "codex", catalogRuntime: "codex", runtimeBackends: backends, list: [solCodex] });
    fireEvent.change(search(), { target: { value: "gpt-5.6-sol" } });
    expect(screen.getByRole("option", { name: /^Quick, Codex/u })).toBeTruthy();
  });

  it("searches labels and canonical names, selects the original model and keeps other runtimes separate", () => {
    const preferences = new PreferencesStore();
    preferences.setModelPreferences("codex", { names: { "openai/gpt-5.6-sol": "Quick" } });
    const onSelect = vi.fn();
    renderPicker({ preferences, onSelect, runtimeBackends: backends, catalogs: cached([codexReady()]) });
    const input = screen.getByRole("combobox", { name: "Search models" });
    fireEvent.change(input, { target: { value: "Quick" } });
    const row = screen.getByRole("option", { name: /^Quick, Codex/u });
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ provider: "openai", id: "gpt-5.6-sol", name: "GPT-5.6-Sol" }), "codex");
    fireEvent.change(input, { target: { value: "GPT-5.6 Sol Pi" } });
    expect(screen.getByRole("option", { name: /^GPT-5.6 Sol, Pi/u })).toBeTruthy();
  });
});

describe("ModelPicker (K142 B: model first)", () => {
  it("lists who made the models on the rail, each model once, and the set-up runtimes that list none after them", () => {
    renderPicker({ runtime: "pi", runtimeBackends: backends, onSelectRuntime: vi.fn(), catalogs: cached([codexReady(), notInstalled]) });
    expect(rail()).toEqual(["Favourites", "Recent", "OpenAI", "Anthropic", "Antigravity, models listed once a thread runs"]);
    // Anthropic wears Claude's spark there, as T3 Code draws it.
    expect(railButton("Anthropic").querySelector(".provider-family-claude-code")).not.toBeNull();
    fireEvent.click(railButton("OpenAI"));
    // GPT-5.6 Sol is one row though Pi reaches it two ways and Codex a third.
    expect(optionNames()).toEqual(["GPT-5.6 Sol, Codex, Plan", "GPT-5.6 Luna, Codex, Plan"]);
    const sol = screen.getAllByRole("option")[0]!;
    expect(within(sol).getAllByRole("img").map((mark) => mark.getAttribute("aria-label"))).toEqual(["Pi", "Codex"]);
    expect(sol.textContent).toMatch(/272k · API \$5\/\$30/u);
  });

  it("filters a maker's models by runtime with pills, a row per way, and keeps each maker's pill", () => {
    const preferences = new PreferencesStore();
    const onSelect = renderPicker({ preferences, runtime: "pi", runtimeBackends: backends, onSelectRuntime: vi.fn(), catalogs: cached([codexReady()]) });
    fireEvent.click(railButton("OpenAI"));
    expect(pills()).toEqual(["All ✓", "Pi", "Codex"]);
    fireEvent.click(pill("Pi"));
    expect(optionNames()).toEqual(["GPT-5.6 Sol, Pi, Plan", "GPT-5.6 Sol, Pi, API key"]);
    expect(screen.getAllByRole("option")[1]!.textContent).toMatch(/API key · \$5\/\$30/u);
    expect(preferences.getSnapshot().pickerRuntimes).toEqual({ openai: "pi" });
    // Tab steps to the next pill without leaving the search.
    fireEvent.keyDown(search(), { key: "Tab" });
    expect(pills()).toEqual(["All", "Pi", "Codex ✓"]);
    // Codex's own order.
    expect(optionNames()).toEqual(["GPT-5.6 Luna, Codex, Plan", "GPT-5.6 Sol, Codex, Plan"]);
    expect(document.activeElement).toBe(search());
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(luna, "codex");
    // Anthropic's models run on Pi alone here: no pills, and its pill is not OpenAI's.
    fireEvent.click(railButton("Anthropic"));
    expect(screen.queryByRole("radiogroup", { name: /^Runs with/u })).toBeNull();
    cleanup();
    renderPicker({ preferences, runtime: "pi", runtimeBackends: backends, onSelectRuntime: vi.fn(), catalogs: cached([codexReady()]) });
    fireEvent.click(railButton("OpenAI"));
    expect(pills()).toEqual(["All", "Pi", "Codex ✓"]);
  });

  it("says on the highlighted row when its way would leave the thread for a new one", () => {
    const onSelect = renderPicker({
      runtime: "pi", runtimeBackends: backends, catalogs: cached([codexReady()]),
      runtimeActions: [{ id: "handoff.continue-in", label: "Continue in", run: vi.fn() }],
    });
    fireEvent.click(railButton("OpenAI"));
    // A thread keeps its runtime where it can: Sol stays on Pi.
    expect(optionNames()[0]).toBe("GPT-5.6 Sol, Pi, Plan");
    expect(highlightedFacts()).not.toMatch(/new thread/u);
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(highlightedFacts()).toMatch(/ · new thread$/u);
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(luna, "codex");
  });

  it("leaves a runtime that is not set up to Settings, behind the rail's last entry", () => {
    const onOpenSettings = vi.fn();
    const onClose = vi.fn();
    renderPicker({ runtime: "pi", runtimeBackends: backends, onSelectRuntime: vi.fn(), catalogs: cached([codexReady(), notInstalled]), onOpenSettings, onClose });
    expect(rail().at(-1)).toBe("Set up providers");
    // Its tooltip names what is left out and why.
    expect(railButton("Set up providers").getAttribute("data-tooltip")).toBe("Set up providers in Settings\nClaude Code · not installed");
    fireEvent.click(railButton("Set up providers"));
    expect(onOpenSettings).toHaveBeenCalledWith("pi", "providers");
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps the thread's own runtime when it is not set up, with what makes it ready (from E)", () => {
    const onOpenSettings = vi.fn();
    renderPicker({ runtime: "claude-code", catalogRuntime: "pi", runtimeBackends: backends, onSelectRuntime: vi.fn(), catalogs: cached([codexReady(), notInstalled]), onOpenSettings });
    fireEvent.click(railButton("Claude Code"));
    fireEvent.click(within(screen.getByRole("region", { name: "Claude Code" })).getByRole("button", { name: "Install Claude Code…" }));
    expect(onOpenSettings).toHaveBeenCalledWith("claude-code", "runtime");
  });

  it.each([
    ["AGY", "not-installed", "Install Antigravity…"],
    ["Gemini", "sign-in-required", "Sign in to Antigravity…"],
  ] as const)("offers the right setup step for %s when there is no model", (query, reason, action) => {
    const onOpenSettings = vi.fn();
    const select = renderPicker({ runtimeBackends: backends, catalogs: cached([["antigravity", { status: "unavailable", reason }]]), onOpenSettings });
    fireEvent.change(search(), { target: { value: query } });
    expect(screen.getByRole("button", { name: action })).toBeDefined();
    expect(search().getAttribute("aria-expanded")).toBe("false");
    expect(search().getAttribute("aria-describedby")).toBe(screen.getByRole("status").id);
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(onOpenSettings).toHaveBeenCalledWith("antigravity", "runtime");
    expect(select).not.toHaveBeenCalled();
  });

  it("keeps matching models ahead of setup and offers the provider form for an unknown name", async () => {
    renderPicker({ runtimeBackends: backends, catalogs: cached([notInstalled]), onOpenSettings: vi.fn() });
    fireEvent.change(search(), { target: { value: "Claude" } });
    expect(screen.queryByRole("button", { name: "Install Claude Code…" })).toBeNull();
    expect(optionNames().length).toBeGreaterThan(0);
    fireEvent.change(search(), { target: { value: "not-a-provider" } });
    expect(screen.getByRole("button", { name: "Add model provider…" })).toBeDefined();
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(await screen.findByRole("dialog", { name: "Add model provider" })).toBeDefined();
  });

  it("searches every provider and runtime at once, one row per model", () => {
    renderPicker({ runtime: "pi", runtimeBackends: backends, onSelectRuntime: vi.fn(), catalogs: cached([codexReady()]) });
    fireEvent.change(search(), { target: { value: "sol" } });
    expect(optionNames()).toEqual(["GPT-5.6 Sol, Codex, Plan"]);
    expect(within(screen.getByRole("option")).getAllByRole("img").map((mark) => mark.getAttribute("aria-label"))).toEqual(["Pi", "Codex"]);
    // Pills belong to a maker's page, not to a search.
    expect(screen.queryByRole("radiogroup", { name: /^Runs with/u })).toBeNull();
  });

  it("pins a model with its way: ⌘n reaches it, Favourites lists it with that way, the row's star is the way's", () => {
    const preferences = new PreferencesStore();
    preferences.toggleFavouriteModel("codex:openai/gpt-5.6-sol");
    const onSelect = renderPicker({ preferences, runtime: "pi", runtimeBackends: backends, onSelectRuntime: vi.fn(), catalogs: cached([codexReady()]) });
    fireEvent.click(railButton("OpenAI"));
    // The pinned way stands for its row.
    expect(screen.getByRole("button", { name: "Unpin GPT-5.6 Sol on Codex" })).toBeTruthy();
    expect(screen.getByText("⌘1")).toBeTruthy();
    fireEvent.click(railButton("Favourites"));
    expect(optionNames()).toEqual(["GPT-5.6 Sol, Codex, Plan"]);
    fireEvent.keyDown(search(), { key: "1", metaKey: true });
    expect(onSelect).toHaveBeenCalledWith(solCodex, "codex");
    expect(preferences.getSnapshot().recentModels).toEqual(["codex:openai/gpt-5.6-sol"]);
    fireEvent.click(railButton("Recent"));
    expect(optionNames()).toEqual(["GPT-5.6 Sol, Codex, Plan"]);
  });

  it("lists a recent model with the thinking level it was last used with, and hands it back on a pick", () => {
    const preferences = new PreferencesStore();
    preferences.noteModelUsed("openai/gpt-5.6-sol");
    preferences.noteModelLevel("openai/gpt-5.6-sol", "high");
    // A model that is no recent one keeps no level.
    preferences.noteModelLevel("openai/gpt-5.6-luna", "low");
    expect(preferences.getSnapshot().recentLevels).toEqual({ "openai/gpt-5.6-sol": "high" });
    const onSelect = renderPicker({ preferences, runtime: "pi", onSelect: vi.fn() }) as ReturnType<typeof vi.fn>;
    fireEvent.click(railButton("Recent"));
    expect(screen.getByRole("option", { name: /GPT-5.6 Sol/u }).textContent).toContain("High");
    fireEvent.click(screen.getByRole("option", { name: /GPT-5.6 Sol/u }));
    expect(onSelect).toHaveBeenCalledWith(models[5], undefined, "high");
    // Another rail entry hands over no level.
    fireEvent.click(railButton("OpenAI"));
    onSelect.mockClear();
    fireEvent.click(screen.getByRole("option", { name: /GPT-5.6 Sol/u }));
    expect(onSelect.mock.calls[0]).toHaveLength(1);
  });

  it("adds a badge's line after the highlighted row's facts", () => {
    const badge = { id: "test.left", applies: () => false, label: "Plan", WayLine: ({ runtime }: { runtime: string }) => <> · 65% left on {runtime}</> };
    render(<TestProviders><ModelPicker models={models} activeKey="anthropic/claude-opus-5" onSelect={vi.fn()} onClose={() => {}} anchor={{ current: null }} badges={[badge]} /></TestProviders>);
    expect(highlightedFacts()).toMatch(/ · 65% left on pi$/u);
    expect([...document.querySelectorAll(".model-row:not(.selected) .model-facts")].some((facts) => /left on/u.test(facts.textContent ?? ""))).toBe(false);
    expect(screen.queryByText("Plan", { selector: ".model-badge" })).toBeNull();
  });

  it("isolates custom names and closes on Escape when a star has focus", () => {
    const preferences = new PreferencesStore();
    const onClose = vi.fn();
    preferences.setModelPreferences("pi", { names: { "anthropic/claude-fable-5-1": "تجربة 5.1" } });
    renderPicker({ preferences, onClose, activeKey: "anthropic/claude-fable-5-1" });
    expect(screen.getByText("تجربة 5.1").getAttribute("dir")).toBe("auto");
    const star = screen.getByRole("button", { name: /Pin تجربة/u });
    star.focus();
    fireEvent.keyDown(star, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows new releases across runtimes and keeps the original selection until a user chooses one", () => {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const onSelect = renderPicker({
      activeKey: "anthropic/claude-opus-5", list: [{ ...models[0]!, releasedAt: yesterday }, models[1]!],
      runtimeBackends: backends, catalogs: cached([codexReady([{ ...solCodex, releasedAt: today }])]),
    });
    fireEvent.click(railButton("New releases"));
    expect(optionNames()).toEqual([expect.stringContaining(today), expect.stringContaining(yesterday)]);
    expect(document.querySelector("time")?.dateTime).toBe(today);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it.each([false, true])("shows a matching CLI update when a new model is missing (phone %s)", (phone) => {
    const width = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const profile = document.body.dataset.profile;
    if (phone) {
      document.body.dataset.profile = "compact";
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    }
    try {
      const version = { tool: "codex", installed: "1.2.0", latest: "1.3.0", updateCommand: "brew upgrade codex" };
      renderPicker({ runtimeBackends: backends.map((backend) => backend.kind === "codex" ? { ...backend, version } : backend),
        catalogs: cached([codexReady()]) });
      const input = phone ? screen.getByRole("textbox", { name: "Find a model" }) : search();
      fireEvent.change(input, { target: { value: "GPT-9.2 Astra" } });
      expect(screen.getByText(/New models may require a CLI update/u).textContent).toContain("brew upgrade codex");
      fireEvent.change(input, { target: { value: "Gemini 9.2 Pro" } });
      expect(screen.queryByText(/New models may require/u)).toBeNull();
    } finally {
      cleanup();
      if (width) Object.defineProperty(window, "innerWidth", width);
      if (profile === undefined) delete document.body.dataset.profile;
      else document.body.dataset.profile = profile;
    }
  });

  it("shows a real display name in place of a raw id and reports offline data on manual refresh", async () => {
    const runtimeTools = vi.fn(async () => ({ tools: [], log: [], modelCatalog: { state: "offline" } }));
    setHostClient({ runtimeTools } as unknown as HostClient);
    try {
      renderPicker({ runtime: "codex", catalogRuntime: "codex", runtimeBackends: backends,
        list: [{ ...solCodex, name: solCodex.id }], catalogs: cached([codexReady()]) });
      expect(screen.getByText(solCodex.name)).toBeTruthy();
      fireEvent.change(search(), { target: { value: "nonexistent model" } });
      fireEvent.click(screen.getByRole("button", { name: "Refresh models" }));
      expect(await screen.findByText(/Using local data/u)).toBeTruthy();
    } finally { setHostClient(undefined); }
  });

  it("folds a maker's legacy models behind one row and badges the newest", () => {
    renderPicker({ list: models.map((model, index) => index === 0 ? { ...model, releasedAt: new Date().toISOString().slice(0, 10) } : model) });
    fireEvent.click(railButton("Anthropic"));
    expect(screen.getByText("NEW")).toBeTruthy();
    expect(screen.queryByText("Claude Opus 4.1")).toBeNull();
    const fold = screen.getByRole("option", { name: /Legacy models/u });
    expect(fold.textContent).toBe("Legacy models 2");
    fireEvent.click(fold);
    expect(screen.getByText("Claude Opus 4.1")).toBeTruthy();
  });

  it("hides a model with every way to run it", () => {
    const preferences = new PreferencesStore();
    renderPicker({ preferences, runtime: "pi", runtimeBackends: backends, onSelectRuntime: vi.fn(), catalogs: cached([codexReady()]) });
    fireEvent.click(railButton("OpenAI"));
    fireEvent.click(screen.getByRole("button", { name: "Hide GPT-5.6 Sol from the picker" }));
    expect(preferences.getSnapshot().modelPreferences.pi?.hidden).toEqual(["openai-codex/gpt-5.6-sol", "openai/gpt-5.6-sol"]);
    expect(preferences.getSnapshot().modelPreferences.codex?.hidden).toEqual(["openai/gpt-5.6-sol"]);
    expect(optionNames()).toEqual(["GPT-5.6 Luna, Codex, Plan"]);
  });

  it("hides the highlighted model from the keyboard with ⌥⇧↵, as the eye does", () => {
    const preferences = new PreferencesStore();
    const onSelect = renderPicker({ preferences, runtime: "pi", runtimeBackends: backends, onSelectRuntime: vi.fn(), catalogs: cached([codexReady()]) });
    fireEvent.click(railButton("OpenAI"));
    expect(optionNames()[0]).toMatch(/^GPT-5.6 Sol/u);
    fireEvent.keyDown(search(), { key: "Enter", altKey: true, shiftKey: true });
    expect(preferences.getSnapshot().modelPreferences.pi?.hidden).toEqual(["openai-codex/gpt-5.6-sol", "openai/gpt-5.6-sol"]);
    expect(preferences.getSnapshot().favouriteModels).toEqual([]);
    expect(onSelect).not.toHaveBeenCalled();
    expect(optionNames()).toEqual(["GPT-5.6 Luna, Codex, Plan"]);
  });

  it("opens a draft bound for a runtime that lists nothing on that runtime, and moves a draft to one", () => {
    const onSelectRuntime = vi.fn();
    renderPicker({ runtime: "antigravity", catalogRuntime: "pi", runtimeBackends: backends, onSelectRuntime });
    expect(screen.getByRole("region", { name: "Antigravity" }).textContent).toMatch(/starts on Antigravity with its default model/u);
    fireEvent.click(railButton("Claude Code"));
    expect(onSelectRuntime).toHaveBeenCalledWith("claude-code");
  });

  it("offers a thread that exists a new thread on a runtime that lists nothing, and what kits do with one", () => {
    const onNewThreadOnRuntime = vi.fn();
    const run = vi.fn();
    renderPicker({ runtime: "pi", runtimeBackends: backends, onNewThreadOnRuntime, runtimeActions: [{ id: "handoff.continue-in", label: "Continue in", run }] });
    fireEvent.click(railButton("Antigravity"));
    expect(screen.getByRole("region", { name: "Antigravity" }).textContent).toMatch(/a thread keeps the runtime it started on/u);
    fireEvent.click(screen.getByRole("button", { name: "Continue in Antigravity" }));
    expect(run).toHaveBeenCalledWith("antigravity");
    fireEvent.click(screen.getByRole("button", { name: "New thread on Antigravity" }));
    expect(onNewThreadOnRuntime).toHaveBeenCalledWith("antigravity");
  });

  it("hands Shift-clicks to the model selection an extension registered, and a plain pick resets it", () => {
    let chosen: string[] = [];
    const listeners = new Set<() => void>();
    const selection = {
      id: "test.selection",
      selected: () => chosen,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      toggle: vi.fn((model: UiModel, current: UiModel | undefined) => {
        chosen = [...(chosen.length === 0 && current ? [`${current.provider}/${current.id}`] : chosen), `${model.provider}/${model.id}`];
        listeners.forEach((listener) => listener());
      }),
      reset: vi.fn(() => { chosen = []; listeners.forEach((listener) => listener()); }),
    };
    const onSelect = vi.fn();
    render(<TestProviders>
      <ModelPicker models={models} activeKey="anthropic/claude-fable-5-1" onSelect={onSelect} onClose={vi.fn()} multiSelect={selection} anchor={{ current: null }} />
    </TestProviders>);
    fireEvent.click(screen.getByText("Claude Opus 5"), { shiftKey: true });
    expect(selection.toggle).toHaveBeenCalledWith(models[1], models[0], "pi", "pi");
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getAllByText("added")).toHaveLength(2);
    expect(screen.getByText("2 models chosen")).toBeTruthy();
    fireEvent.click(screen.getByText("Claude Opus 5"));
    expect(selection.reset).toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith(models[1]);
  });

  it("highlights a row once the pointer rests on it, not while it passes", () => {
    vi.useFakeTimers();
    try {
      renderPicker({ runtime: "pi", runtimeBackends: backends, onSelectRuntime: vi.fn(), catalogs: cached([codexReady()]) });
      fireEvent.click(railButton("OpenAI"));
      const [, lunaRow] = screen.getAllByRole("option");
      fireEvent.mouseEnter(lunaRow!);
      fireEvent.mouseLeave(lunaRow!);
      act(() => { vi.advanceTimersByTime(300); });
      expect(lunaRow!.getAttribute("aria-selected")).toBe("false");
      fireEvent.mouseEnter(lunaRow!);
      act(() => { vi.advanceTimersByTime(300); });
      expect(lunaRow!.getAttribute("aria-selected")).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("touch model display names", () => {
  it("finds a custom label and hands on the canonical model", () => {
    const width = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const profile = document.body.dataset.profile;
    document.body.dataset.profile = "compact";
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    try {
      const preferences = new PreferencesStore();
      preferences.setModelPreferences("pi", { names: { "anthropic/claude-fable-5-1": "Writer" } });
      const onSelect = vi.fn();
      renderPicker({ preferences, onSelect });
      const page = screen.getByRole("dialog", { name: "Thread settings" });
      fireEvent.change(within(page).getByRole("textbox", { name: "Find a model" }), { target: { value: "Writer" } });
      fireEvent.click(within(page).getByRole("radio", { name: "Writer" }));
      expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ provider: "anthropic", id: "claude-fable-5-1", name: "Claude Fable 5.1" }));
    } finally {
      cleanup();
      if (width) Object.defineProperty(window, "innerWidth", width);
      if (profile === undefined) delete document.body.dataset.profile;
      else document.body.dataset.profile = profile;
    }
  });
});

describe("where the picker opens", () => {
  it("keeps refresh in reach on a phone and filters recent models across accounts without switching", async () => {
    const width = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const profile = document.body.dataset.profile;
    document.body.dataset.profile = "compact";
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    const runtimeTools = vi.fn(async () => ({ tools: [], log: [], modelCatalog: { state: "offline" } }));
    setHostClient({ runtimeTools } as unknown as HostClient);
    try {
      const today = new Date().toISOString().slice(0, 10);
      const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
      const newest = { ...models[0]!, releasedAt: today };
      const onSelect = renderPicker({ activeKey: "anthropic/claude-opus-5", list: [newest, models[1]!],
        runtimeBackends: backends, catalogs: cached([codexReady([{ ...solCodex, releasedAt: yesterday }])]) });
      const refresh = await screen.findByRole("button", { name: "Refresh models" });
      expect(refresh.compareDocumentPosition(screen.getAllByRole("radio")[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const releases = screen.getByRole("button", { name: "New releases" });
      fireEvent.click(releases);
      const recent = within(screen.getByRole("radiogroup", { name: "New releases" }));
      expect(recent.getAllByRole("radio").map((row) => row.getAttribute("aria-label"))).toEqual([
        expect.stringContaining("Claude Fable 5.1, Pi · Anthropic · Plan, released " + today),
        expect.stringContaining("Codex · OpenAI · Plan, released " + yesterday),
      ]);
      fireEvent.click(recent.getByRole("button", { name: "Favourite Claude Fable 5.1" }));
      fireEvent.click(screen.getByRole("button", { name: "Show favourite models" }));
      expect(recent.getAllByRole("radio")).toHaveLength(1);
      fireEvent.click(refresh);
      expect(await screen.findByText(/Using local data/u)).toBeTruthy();
      expect(runtimeTools).toHaveBeenCalledExactlyOnceWith("refresh");
      expect(releases.getAttribute("aria-pressed")).toBe("true");
      expect(onSelect).not.toHaveBeenCalled();
      fireEvent.click(recent.getByRole("radio"));
      expect(onSelect).toHaveBeenCalledExactlyOnceWith(newest);
    } finally {
      setHostClient(undefined);
      cleanup();
      if (width) Object.defineProperty(window, "innerWidth", width);
      if (profile === undefined) delete document.body.dataset.profile;
      else document.body.dataset.profile = profile;
    }
  });

  it("keeps the tablet picker as a popover and switches to a sheet in a narrow window, with Back and the thinking row", () => {
    const width = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const profile = document.body.dataset.profile;
    document.body.dataset.profile = "compact";
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 820 });
    const onOpenThinking = vi.fn();
    const onSelect = vi.fn();
    try {
      renderPicker({ onOpenThinking, onSelect });
      const picker = screen.getByRole("dialog", { name: "Select model" });
      expect(picker.classList.contains("model-picker-sheet")).toBe(false);
      expect(within(picker).queryByRole("button", { name: "Done" })).toBeNull();
      act(() => {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
        window.dispatchEvent(new Event("resize"));
      });
      const page = screen.getByRole("dialog", { name: "Thread settings" });
      expect(page.classList.contains("mobile-page")).toBe(true);
      expect(within(page).getByRole("button", { name: "Back" })).toBeTruthy();
      fireEvent.change(within(page).getByRole("textbox", { name: "Find a model" }), { target: { value: "Fable" } });
      expect(within(page).getAllByRole("radio")).toHaveLength(1);
      fireEvent.click(within(page).getByRole("button", { name: "Favourite Claude Fable 5.1" }));
      fireEvent.click(within(page).getByRole("button", { name: "Show favourite models" }));
      fireEvent.click(within(page).getByRole("radio", { name: "Claude Fable 5.1" }));
      expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "claude-fable-5-1" }));
      fireEvent.click(within(page).getByRole("button", { name: /^Thinking and speed/u }));
      expect(onOpenThinking).toHaveBeenCalled();
    } finally {
      cleanup();
      if (width) Object.defineProperty(window, "innerWidth", width);
      if (profile === undefined) delete document.body.dataset.profile;
      else document.body.dataset.profile = profile;
    }
  });

  it("draws the phone sheet's marks as the desktop does: a runtime's on its group, a maker's and the runtimes' on a row", () => {
    const width = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const profile = document.body.dataset.profile;
    document.body.dataset.profile = "compact";
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    const instance: UiRuntimeBackend = { kind: "codex@work", label: "Codex (work)", homeProviders: ["openai"] };
    const catalogs = cached([codexReady(), ["codex@work", { status: "ready", catalog: { kind: "codex@work", models: [luna], thinkingLevels: {} } }]]);
    try {
      renderPicker({ runtime: "pi", runtimeBackends: [...backends, instance], onSelectRuntime: vi.fn(), catalogs });
      const page = screen.getByRole("dialog", { name: "Thread settings" });
      const groupOf = (label: string) => [...page.querySelectorAll<HTMLElement>(".mobile-model-group")].find((group) => group.querySelector(":scope > span:not(.mobile-model-mark)")?.textContent === label)!;
      // The group's mark wears the rail's treatment, in the rail's box, and a second instance carries its initials.
      expect(groupOf("Pi").querySelector(".mobile-model-mark > .provider-icon-stack.rail-icon .provider-family-pi")).toBeTruthy();
      expect(groupOf("Codex (work)").querySelector(".mobile-model-mark > .rail-instance")?.textContent).toBe("W");
      expect(groupOf("Codex").querySelector(".rail-instance")).toBeNull();
      // A row: the maker as the rail draws it, then every runtime that runs the model as a desktop row does.
      const sol = within(page).getAllByRole("radio", { name: "GPT-5.6 Sol" })[0]!;
      expect(sol.querySelector(".mobile-model-mark > .rail-icon .provider-family-openai")).toBeTruthy();
      expect(sol.querySelector(".model-facts > .model-runtimes > .row-icon")).toBeTruthy();
      expect(sol.querySelectorAll(".model-runtimes > .row-icon")).toHaveLength(2);
      expect(sol.querySelector(".model-runtimes .provider-family-pi")).toBeTruthy();
      expect(sol.querySelector(".model-runtimes .provider-family-codex")).toBeTruthy();
      // Anthropic by Claude's spark, as the rail draws the maker.
      expect(within(page).getByRole("radio", { name: "Claude Opus 5" }).querySelector(".mobile-model-mark .provider-family-claude-code")).toBeTruthy();
    } finally {
      cleanup();
      if (width) Object.defineProperty(window, "innerWidth", width);
      if (profile === undefined) delete document.body.dataset.profile;
      else document.body.dataset.profile = profile;
    }
  });

  it("draws a runtime instance in the desktop rail with the same initials on its mark", () => {
    const instance: UiRuntimeBackend = { kind: "codex@work", label: "Codex (work)", homeProviders: ["openai"] };
    renderPicker({ runtime: "pi", runtimeBackends: [...backends, instance], onSelectRuntime: vi.fn(), catalogs: cached([codexReady()]) });
    expect(railButton("Codex \\(work\\)").querySelector(".rail-instance")?.textContent).toBe("W");
  });

  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

  it("sits 6 px above the composer's frame at its left edge, not at the chip that opened it (design 1l)", () => {
    const frame = document.createElement("div");
    const chip = document.createElement("button");
    frame.append(chip);
    document.body.append(frame);
    frame.getBoundingClientRect = () => rect(260, 600, 360, 110);
    chip.getBoundingClientRect = () => rect(268, 660, 120, 28);
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains("popover") ? rect(0, 0, 460, 300) : original.call(this);
    };
    try {
      render(<TestProviders><ModelPicker models={models} onSelect={vi.fn()} onClose={() => {}} anchor={{ current: chip }} placeAgainst={{ current: frame }} /></TestProviders>);
      const popover = screen.getByRole("dialog", { name: "Select model" });
      expect(popover.style.left).toBe("260px");
      expect(popover.style.top).toBe(`${600 - 6 - 300}px`);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
      frame.remove();
    }
  });

  it("asks every runtime for its models again from the options menu (K124)", async () => {
    const runtimeTools = vi.fn(async () => ({ tools: [], log: [] }));
    setHostClient({ runtimeTools } as unknown as HostClient);
    try {
      renderPicker();
      fireEvent.click(screen.getByRole("button", { name: "Sort and filter" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Refresh models" }));
      await waitFor(() => expect(runtimeTools).toHaveBeenCalledWith("refresh"));
    } finally {
      setHostClient(undefined);
    }
  });
});

it("prefers Claude Code for new Anthropic conversations while keeping an explicitly pinned Pi way", () => {
  const catalog = cached([["claude-code", { status: "ready", catalog: { kind: "claude-code", models: [models[0]!], thinkingLevels: {} } }]]);
  const preferences = new PreferencesStore();
  const picked = renderPicker({ runtime: "pi", runtimeBackends: backends, onSelectRuntime: vi.fn(), catalogs: catalog, preferences });
  fireEvent.click(railButton("Anthropic"));
  expect(optionNames()[0]).toBe("Claude Fable 5.1, Claude Code, Plan");
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(picked).toHaveBeenCalledWith(models[0], "claude-code");
  cleanup();
  preferences.toggleFavouriteModel("anthropic/claude-fable-5-1");
  renderPicker({ runtime: "pi", runtimeBackends: backends, onSelectRuntime: vi.fn(), catalogs: catalog, preferences });
  fireEvent.click(railButton("Anthropic"));
  expect(optionNames()[0]).toBe("Claude Fable 5.1, Pi, Plan");
});
