// @vitest-environment jsdom
import { useState, type ReactElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tooltipProps, type DiscoveredHost, type EnvironmentPairResult, type HostExtensionClient, type HostReadiness, type HostResources, type PlatformEnvironments, type UiDiscoveredHosts, type UiEnvironment, type UiEnvironments, type WorkbenchActions } from "tau";
import { createKitHarness, createMemoryStorage, HostClientProvider, RendererServicesProvider, setClientStorage, ThreadStore, ThreadStoreContext, WorkbenchShellContext } from "../../src/renderer/test-support/kit-harness.js";
import { autoRunOn, createAutoRunOnHook, RUN_ON_KEY } from "./auto.js";
import { ARRIVAL_KEY, createRailSection, environmentsExtension } from "./desktop.js";
import { followArrival, otherMachines, readPendingArrival, statusText, unavailableReason } from "./machines.js";
import { agentThreadsSource, createMachineCardRow, createMachineThreads, createShownMachine } from "./rail.js";
import { createRunOnSource, runOnDetail, RunOnDefaultRow, type RunOnBringing } from "./run-on.js";
import { createBringChoice, createBringProjectHook, createProjectIdentities, matchProject, REMOTE_WORK_EXTENSION_ID } from "./bring-project.js";
import { createMachinesPage } from "./settings.js";
import { machineKitClient } from "./machine-kit.js";
import { MachineSetup, setupRows, stateText } from "./setup.js";
import { MACHINES_SETTINGS_PAGE, REMOTE_AGENT_THREADS_SERVICE, WORKSPACE_STORE_SERVICE, type DraftMachineProps, type RunOnDefault } from "./protocol.js";

afterEach(cleanup);

const machine = (id: string, patch: Partial<UiEnvironment> = {}): UiEnvironment => ({
  id, name: id, local: false, status: "connected", threads: [], threadCount: 0, projects: [], ...patch,
});

const laptop = machine("laptop", { local: true, threads: [{ id: "l1", path: "/l/1", title: "Local work", projectName: "tau", modifiedAt: 0 }], threadCount: 1 });
const studio = machine("studio", {
  roundTripMs: 4,
  threads: [
    { id: "s1", path: "/s/1", title: "Fix the build", projectName: "api", modifiedAt: 0, running: true },
    { id: "s2", path: "/s/2", title: "Write docs", projectName: "api", modifiedAt: 0 },
  ],
  threadCount: 2,
  projects: [{ name: "api", lastOpenedAt: 1, workspaceId: "ws-api" }],
});
const attic = machine("attic", { status: "offline", lastSeenAt: 0, threads: [{ id: "a1", path: "/a/1", title: "Old idea", projectName: "misc", modifiedAt: 0 }] });

function fakeEnvironments(initial: UiEnvironments) {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  const environments = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    pair: vi.fn(async (): Promise<EnvironmentPairResult> => ({ state: "added", environment: studio })),
    cancelPairing: vi.fn(async () => undefined),
    rename: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    retry: vi.fn(async () => undefined),
    open: vi.fn(async () => undefined),
    takeArrival: vi.fn(async () => undefined),
    showLocal: vi.fn(async () => undefined),
    discover: vi.fn(async (): Promise<UiDiscoveredHosts> => ({ hosts: [], serviceType: "_tau-test._tcp" })),
    setPreferences: vi.fn(async () => undefined),
  } satisfies PlatformEnvironments;
  const set = (next: UiEnvironments) => { snapshot = next; act(() => listeners.forEach((listener) => listener())); };
  return { environments, set };
}

/** The providers a settings row needs; `client` holds the config levels it reads and writes. */
function withSettings(node: ReactElement, client?: unknown) {
  const { preferences } = createKitHarness();
  return <HostClientProvider client={client as never}><RendererServicesProvider services={{ preferences }}>{node}</RendererServicesProvider></HostClientProvider>;
}

function fakeActions(patch: Partial<WorkbenchActions> = {}): WorkbenchActions {
  return new Proxy(patch, { get: (target, key) => (target as Record<string, unknown>)[key as string] ?? vi.fn() }) as WorkbenchActions;
}

/** Workspace Kit's Run-on pill, cut down: the machine it names, and the rows it opens. */
function createRunOnControl(environments: PlatformEnvironments, host?: HostExtensionClient, bringing?: RunOnBringing, runOnDefault?: () => RunOnDefault | undefined) {
  const source = createRunOnSource(environments, host, bringing, runOnDefault);
  function Pill(props: DraftMachineProps) {
    const chosen = source.useMachine(props);
    const [open, setOpen] = useState(false);
    if (!chosen) return null;
    return <>
      <button aria-label={`Run on ${chosen.name}`} {...(chosen.tooltip ? tooltipProps(chosen.tooltip) : {})} onClick={() => setOpen(!open)}>{chosen.name}</button>
      {open ? <div onClickCapture={() => setOpen(false)}><source.Section {...props} touch={false} /></div> : null}
    </>;
  }
  return function Control(props: DraftMachineProps) {
    return <ThreadStoreContext.Provider value={new ThreadStore()}><Pill {...props} /></ThreadStoreContext.Provider>;
  };
}

const row = (name: RegExp) => within(screen.getByRole("group", { name: "Machines" })).getByRole("button", { name });
const queryRow = (name: RegExp) => screen.queryByRole("group", { name: "Machines" }) && within(screen.getByRole("group", { name: "Machines" })).queryByRole("button", { name });

describe("a kit on another machine", () => {
  it("routes commands there and hears only the requested event name", async () => {
    const { environments: base } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const invokeExtension = vi.fn(async () => "answer");
    const off = vi.fn();
    let receive: (name: string, payload: unknown) => void = () => undefined;
    const onExtensionEvent = vi.fn((_machine: string, _extension: string, listener: typeof receive) => { receive = listener; return off; });
    const host = machineKitClient({ ...base, invokeExtension, onExtensionEvent }, "studio", "tau.codex");
    await expect(host.invoke("sign-in-state", { instance: "default" })).resolves.toBe("answer");
    expect(invokeExtension).toHaveBeenCalledWith("studio", "tau.codex", "sign-in-state", { instance: "default" });
    const listener = vi.fn();
    const stop = host.onEvent("sign-in", listener);
    receive("import-progress", { done: 1 });
    expect(listener).not.toHaveBeenCalled();
    receive("sign-in", { phase: "waiting" });
    expect(listener).toHaveBeenCalledWith({ phase: "waiting" });
    stop();
    expect(off).toHaveBeenCalledOnce();
    expect(host.watch).toBeUndefined();
  });

  it("passes import timeouts and handles a platform without remote kit support", async () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: true });
    const invokeExtension = vi.fn(async () => undefined);
    await machineKitClient({ ...environments, invokeExtension }, "studio", "tau.onboarding", { timeoutMs: 120_000 }).invoke("import");
    expect(invokeExtension).toHaveBeenCalledWith("studio", "tau.onboarding", "import", undefined, { timeoutMs: 120_000 });
    const unsupported = machineKitClient(environments, "studio", "tau.codex");
    expect(() => unsupported.invoke("sign-in-state")).toThrow("This window cannot reach extensions of other machines.");
    expect(() => unsupported.onEvent("sign-in", vi.fn())()).not.toThrow();
  });
});

describe("Set up a machine", () => {
  const readiness = (runtimes: HostReadiness["runtimes"]): HostReadiness => ({ checkedAt: 0, runtimes, git: { mergeTree: true }, disk: { path: "/work" }, display: { kind: "none" } });
  function setup(connected = true) {
    const { environments: base } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const invokeExtension = vi.fn(async (_machine: string, _kit: string, command: string) => command === "tools" ? { tools: [{ id: "claude-code", install: "curl install-claude" }] } : command === "sign-in-state" ? { methods: [{ id: "chatgpt", label: "Sign in with ChatGPT", kind: "browser" }], account: { signedIn: false } } : undefined);
    const environments = { ...base, invokeExtension, onExtensionEvent: vi.fn(() => () => undefined), setAgents: vi.fn(async () => ({ state: "on" as const })) };
    const invoke = vi.fn(async (command: string, input?: unknown) => command === "agents" ? { available: true, machines: connected ? [{ id: "studio", name: "studio", status: "connected" }] : [] } : (input as { machine?: string })?.machine === "laptop" ? readiness([{ kind: "codex", label: "Codex", state: "ready", account: "me@example.com" }]) : readiness([{ kind: "codex", label: "Codex", state: "sign-in-required" }, { kind: "claude-code", label: "Claude Code", state: "not-installed" }]));
    const host: HostExtensionClient = { invoke, onEvent: vi.fn(() => () => undefined) };
    return { environments, host, invokeExtension };
  }

  it("merges kinds in here's order, then kinds found only there", () => {
    const here = readiness([{ kind: "pi", label: "Pi", state: "ready" }, { kind: "codex", label: "Codex", state: "ready" }]);
    const there = readiness([{ kind: "codex", label: "Codex there", state: "sign-in-required" }, { kind: "claude-code", label: "Claude Code", state: "not-installed" }]);
    const rows = setupRows(here, there);
    expect(rows.map((entry) => entry.kind)).toEqual(["pi", "codex", "claude-code"]);
    expect(rows[1]).toMatchObject({ label: "Codex", here: here.runtimes[1], there: there.runtimes[0] });
  });

  it("names every readiness state", () => {
    expect(stateText(undefined)).toBe("unavailable");
    expect(stateText({ kind: "codex", label: "Codex", state: "ready", account: "me" })).toBe("ready (me)");
    expect(stateText({ kind: "pi", label: "Pi", state: "ready" })).toBe("ready");
    expect(stateText({ kind: "codex", label: "Codex", state: "sign-in-required" })).toBe("not signed in");
    expect(stateText({ kind: "codex", label: "Codex", state: "not-installed" })).toBe("not installed");
    expect(stateText({ kind: "codex", label: "Codex", state: "unavailable", note: "offline" })).toBe("offline");
    expect(stateText({ kind: "codex", label: "Codex", state: "checking" })).toBe("checking…");
  });

  it("reads both machines and opens sign-in on the other machine", async () => {
    const { environments, host, invokeExtension } = setup();
    render(<MachineSetup environments={environments} host={host} machine={studio} onDone={vi.fn()} />);
    const table = await screen.findByRole("table", { name: "Agents here and on studio" });
    expect(await within(table).findByText("not signed in")).toBeTruthy();
    expect(await within(table).findByText("ready (me@example.com)")).toBeTruthy();
    expect(await within(table).findByText("curl install-claude")).toBeTruthy();
    fireEvent.click(within(table).getByRole("button", { name: "Sign in on studio" }));
    expect(await screen.findByText("Sign in with ChatGPT")).toBeTruthy();
    expect(invokeExtension).toHaveBeenCalledWith("studio", "tau.codex", "sign-in-state", undefined);
    expect(environments.onExtensionEvent).toHaveBeenCalledWith("studio", "tau.codex", expect.any(Function));
  });

  it("offers the agents switch before it can read readiness", async () => {
    const { environments, host } = setup(false);
    render(<MachineSetup environments={environments} host={host} machine={studio} onDone={vi.fn()} />);
    expect(await screen.findByText("Let this machine's agents work on studio first; the setup reads the machine over their connection.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("switch", { name: "This machine's agents may work on studio" })).toBeTruthy();
    await waitFor(() => expect(host.invoke).toHaveBeenCalledWith("agents"));
    expect(host.invoke).not.toHaveBeenCalledWith("readiness", expect.anything());
  });

  it("marks onboarding complete on Done, also if the command fails", async () => {
    const { environments, host, invokeExtension } = setup();
    const onDone = vi.fn();
    render(<MachineSetup environments={environments} host={host} machine={studio} onDone={onDone} />);
    invokeExtension.mockRejectedValueOnce(new Error("older Tau"));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(invokeExtension).toHaveBeenCalledWith("studio", "tau.onboarding", "complete", undefined);
  });

  it("opens setup after adding a machine", async () => {
    const { environments, host } = setup();
    const Page = createMachinesPage(environments, host);
    render(withSettings(<Page />));
    fireEvent.change(screen.getByRole("textbox", { name: "Pairing link or address" }), { target: { value: "link" } });
    const add = screen.getByRole("button", { name: "Add machine" });
    await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(add);
    expect(await screen.findByRole("region", { name: "Set up studio" })).toBeTruthy();
    expect(await screen.findByText("not signed in")).toBeTruthy();
  });
});

describe("Machines Kit", () => {
  it("draws nothing in a client that has no window process", () => {
    const { registry } = createKitHarness();
    registry.activate(environmentsExtension);
    expect(registry.getSettingsPages()).toEqual([]);
    expect(registry.getComposerControls()).toEqual([]);
  });

  it("adds its page, command and chip, and its threads and arrivals to Workspace Kit's rail", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: true });
    const { registry } = createKitHarness(undefined, undefined, { environments });
    const registered = vi.fn(() => () => undefined);
    const listed = vi.fn(() => () => undefined);
    const card = vi.fn(() => () => undefined);
    const runOn = vi.fn(() => () => undefined);
    registry.activate({ id: "workspace-stub", name: "Workspace", activate: (context) => { context.provideService(WORKSPACE_STORE_SERVICE, { registerRailSection: registered, registerRailThreads: listed, registerThreadCardSection: card, registerDraftMachine: runOn }); } });
    registry.activate(environmentsExtension);
    expect(registry.getSettingsPages().map((page) => page.id)).toEqual(["environments.machines"]);
    expect(registry.getSettingsSections(MACHINES_SETTINGS_PAGE)).toContainEqual(expect.objectContaining({
      id: "environments.update-everything", rows: [expect.objectContaining({ id: "setting-update-everything" })],
    }));
    expect(registry.getComposerControls()).toEqual([]);
    // A new thread's machine goes into Workspace Kit's Run-on pill (design 1k), not under the heading.
    expect(registry.getRegions("draft-actions")).toEqual([]);
    expect(runOn).toHaveBeenCalledWith(expect.objectContaining({ useMachine: expect.any(Function), Section: expect.any(Function) }));
    expect(registry.getCommands().some((command) => command.id === "environments.add")).toBe(true);
    expect(registered).toHaveBeenCalledTimes(1);
    expect(listed).toHaveBeenCalledTimes(1);
    expect(card).toHaveBeenCalledWith(expect.objectContaining({ place: "row", order: 20 }));
    registry.deactivate(environmentsExtension.id);
    expect(registry.getSettingsPages()).toEqual([]);
  });
});

describe("the machine on a rail row's hover card", () => {
  const Row = ({ children }: { icon: unknown; children: ReactElement | string }) => <p>{children}</p>;

  it("names the machine the window shows for its own threads, and leaves another machine's row to name its own", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const MachineCardRow = createMachineCardRow(environments);
    const view = render(<MachineCardRow external={false} Row={Row as never} />);
    expect(view.container.textContent).toBe("laptop");
    cleanup();
    expect(render(<MachineCardRow external Row={Row as never} />).container.textContent).toBe("");
  });
});

describe("the other machines' threads in the rail", () => {
  const titles = (source: ReturnType<typeof createMachineThreads>) => source.threads().map((thread) => `${thread.session.title} on ${thread.machine.name}`);

  it("lists nothing while this is the only machine", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: true });
    expect(createMachineThreads(environments).threads()).toEqual([]);
  });

  it("gives each thread of another machine that machine's mark and a key of its own, and opens it there", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio, attic], secureStorage: true });
    const source = createMachineThreads(environments);
    expect(titles(source)).toEqual(["Old idea on attic", "Fix the build on studio", "Write docs on studio"]);
    const build = source.threads().find((thread) => thread.session.title === "Fix the build")!;
    expect(build).toMatchObject({ key: "machine:studio:s1", running: true, machine: { name: "studio" } });
    // Grouped by name with this machine's project, never taken for one of its folders.
    expect(build.session).toMatchObject({ projectName: "api", projectPath: "studio:api", path: "/s/1" });
    const listener = vi.fn();
    const stop = source.subscribe(listener);
    build.open(fakeActions());
    expect(environments.open).toHaveBeenCalledWith("studio", { thread: { path: "/s/1" } });
    expect(source.threads().find((thread) => thread.key === "machine:studio:s1")?.opening).toBe(true);
    expect(listener).toHaveBeenCalled();
    stop();
  });

  it("reads which threads are settled on their machine, and settles them there", async () => {
    const { environments: base } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const readExtension = vi.fn(async () => ({ threads: { s2: { settledAt: 1, settledBy: "inactive" } }, settings: {} }));
    const invokeExtension = vi.fn(async () => ({ threads: { s1: { settledAt: 2, settledBy: "user" }, s2: { settledAt: 1 } }, settings: {} }));
    const environments = { ...base, readExtension, invokeExtension };
    const source = createMachineThreads(environments);
    const stop = source.subscribe(() => undefined);
    await act(async () => undefined);
    expect(readExtension).toHaveBeenCalledWith("studio", "tau.thread-rail", "state");
    const settled = () => source.threads().filter((thread) => thread.settled).map((thread) => thread.key);
    expect(settled()).toEqual(["machine:studio:s2"]);
    source.threads().find((thread) => thread.key === "machine:studio:s1")!.toggleSettled!(fakeActions());
    // Shown at once, before the machine answers.
    expect(settled()).toEqual(["machine:studio:s1", "machine:studio:s2"]);
    await act(async () => undefined);
    expect(invokeExtension).toHaveBeenCalledWith("studio", "tau.thread-rail", "patch", { patches: { s1: expect.objectContaining({ settledBy: "user", settledAt: expect.any(Number) }) } });
    // The same list is not read again.
    expect(readExtension.mock.calls.filter((call: unknown[]) => call[1] === "tau.thread-rail")).toHaveLength(1);
    stop();
  });

  it("marks threads that wait on work on their machine: a background task there or a watched pull request", async () => {
    const busy = machine("studio", { threads: [
      { id: "s1", path: "/s/1", title: "Watch", projectName: "api", modifiedAt: 5 },
      { id: "s2", path: "/s/2", title: "Task", projectName: "api", modifiedAt: 4, background: true },
      { id: "s3", path: "/s/3", title: "Idle", projectName: "api", modifiedAt: 3 },
    ] });
    const { environments: base } = fakeEnvironments({ shown: "laptop", environments: [laptop, busy], secureStorage: true });
    const readExtension = vi.fn(async (_machine: string, extension: string) => extension === "tau.review"
      ? { watches: [{ threadId: "s1", status: "watching" }, { threadId: "s3", status: "ended" }] }
      : { threads: {}, settings: {} });
    const source = createMachineThreads({ ...base, readExtension });
    const stop = source.subscribe(() => undefined);
    await act(async () => undefined);
    expect(readExtension).toHaveBeenCalledWith("studio", "tau.review", "watch-list");
    expect(source.threads().filter((thread) => thread.background).map((thread) => thread.key)).toEqual(["machine:studio:s1", "machine:studio:s2"]);
    stop();
  });

  it("reads no watches from a machine without Review Kit", async () => {
    const { environments: base } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const readExtension = vi.fn(async (_machine: string, extension: string) => { if (extension === "tau.review") throw new Error("no such extension"); return { threads: {} }; });
    const source = createMachineThreads({ ...base, readExtension });
    const stop = source.subscribe(() => undefined);
    await act(async () => undefined);
    expect(source.threads().some((thread) => thread.background)).toBe(false);
    stop();
  });

  it("takes a settle back when the machine refuses it, and says why", async () => {
    const { environments: base } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const environments = {
      ...base,
      readExtension: vi.fn(async () => ({ threads: {}, settings: {} })),
      invokeExtension: vi.fn(async () => { throw new Error("studio lets this device read only."); }),
    };
    const source = createMachineThreads(environments);
    const stop = source.subscribe(() => undefined);
    await act(async () => undefined);
    const notify = vi.fn();
    source.threads()[0]!.toggleSettled!(fakeActions({ notify }));
    await act(async () => undefined);
    expect(source.threads().some((thread) => thread.settled)).toBe(false);
    expect(notify).toHaveBeenCalledWith("studio lets this device read only.", "error");
    stop();
  });

  it("offers no settling on a machine that lets this device read only", async () => {
    const { environments: base } = fakeEnvironments({ shown: "laptop", environments: [laptop, { ...studio, readOnly: true }], secureStorage: true });
    const environments = { ...base, readExtension: vi.fn(async () => ({ threads: {} })), invokeExtension: vi.fn() };
    const source = createMachineThreads(environments);
    const stop = source.subscribe(() => undefined);
    await act(async () => undefined);
    expect(source.threads().every((thread) => !thread.toggleSettled)).toBe(true);
    stop();
  });

  it("carries the thread's branch, cost and runtime from that machine's index", () => {
    const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 2, costUsd: 0.5, turns: 1 };
    const rich = machine("studio", { threads: [{ id: "s9", path: "/s/9", title: "Tune", projectName: "api", modifiedAt: 5, projectLabel: "feat/x", usage, backendKind: "codex", modelProvider: "openai" }] });
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, rich], secureStorage: true });
    expect(createMachineThreads(environments).threads()[0]?.session).toMatchObject({ projectLabel: "feat/x", usage, backendKind: "codex", modelProvider: "openai", modifiedAt: 5 });
  });

  it("keeps a worktree's root project icon in another machine's row", () => {
    const icon = "data:image/svg+xml;base64,PHN2Zy8+";
    const rich = machine("studio", {
      projects: [{ workspaceId: "root", name: "api", lastOpenedAt: 1, icon }],
      threads: [{ id: "s9", workspaceId: "worktree", path: "/s/9", title: "Tune", projectName: "api", modifiedAt: 5 }],
    });
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, rich], secureStorage: true });
    expect(createMachineThreads(environments).threads()[0]?.projectIcon).toBe(icon);
  });

  it("keeps an offline machine's threads listed but closed, with the reason", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, attic], secureStorage: true });
    const [idea] = createMachineThreads(environments).threads();
    expect(idea?.unavailable).toMatch(/^attic is offline/u);
  });

  it("looks in on a thread there in a tab here, where the core offers it, and not on an older core", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const openThread = vi.fn();
    const [build] = createMachineThreads({ ...environments, watchThread: () => () => undefined }).threads();
    build?.lookIn?.(fakeActions({ openThread }));
    expect(openThread).toHaveBeenCalledWith("s1", { pin: true, machine: "studio" });
    expect(environments.open).not.toHaveBeenCalled();
    // An older core has no look-in, and would read the id as this machine's thread.
    expect(createMachineThreads(environments).threads()[0]?.lookIn).toBeUndefined();
  });

  it("answers the same list until something changed", () => {
    const { environments, set } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const source = createMachineThreads(environments);
    const first = source.threads();
    expect(source.threads()).toBe(first);
    set({ shown: "laptop", environments: [laptop, studio, attic], secureStorage: true });
    expect(source.threads()).not.toBe(first);
  });

  it("leaves out the threads this machine's sub-agents run there", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const { registry } = createKitHarness(undefined, undefined, { environments });
    const listeners = new Set<() => void>();
    let agents = new Set(["s1"]);
    registry.activate({
      id: "agents-stub", name: "Agents",
      activate: (context) => {
        context.provideService(REMOTE_AGENT_THREADS_SERVICE, {
          threadsOn: (id: string) => (id === "studio" ? agents : new Set<string>()),
          subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        });
      },
    });
    registry.activate(environmentsExtension);
    const source = createMachineThreads(environments);
    const stop = source.subscribe(() => undefined);
    expect(titles(source)).toEqual(["Write docs on studio"]);
    // Once the agent's thread there is let go, it is the machine's own again.
    agents = new Set();
    act(() => listeners.forEach((listener) => listener()));
    expect(titles(source)).toEqual(["Fix the build on studio", "Write docs on studio"]);
    stop();
    registry.deactivate(environmentsExtension.id);
    expect(agentThreadsSource.threadsOn("studio")).toBeUndefined();
  });

  it("lists this machine's threads, with its mark, while the window shows another", () => {
    const { environments } = fakeEnvironments({ shown: "studio", environments: [laptop, studio], secureStorage: true });
    const source = createMachineThreads(environments);
    expect(titles(source)).toEqual(["Local work on laptop"]);
    source.threads()[0]?.open(fakeActions());
    expect(environments.open).toHaveBeenCalledWith("laptop", { thread: { path: "/l/1" } });
  });
});

describe("the title bar", () => {
  it("names the machine the window shows, and nothing while it shows this one", () => {
    const here = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const Here = createShownMachine(here.environments);
    const { container } = render(<Here actions={fakeActions()} />);
    expect(container.innerHTML).toBe("");
    cleanup();
    const there = fakeEnvironments({ shown: "studio", environments: [laptop, studio], secureStorage: true });
    const There = createShownMachine(there.environments);
    render(<There actions={fakeActions()} />);
    const shown = screen.getByRole("button", { name: "Showing studio" });
    expect(shown.querySelector("span")?.getAttribute("dir")).toBe("auto");
    fireEvent.click(shown);
    fireEvent.click(screen.getByRole("menuitem", { name: /Back to laptop/u }));
    expect(there.environments.showLocal).toHaveBeenCalledTimes(1);
  });
});

describe("Run on", () => {
  it("asks for a machine only when the persisted default is Ask", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    let preference: RunOnDefault | undefined;
    const source = createRunOnSource(environments, undefined, undefined, () => preference);
    expect(source.openOnDraft?.()).toBe(false);
    preference = "ask";
    expect(source.openOnDraft?.()).toBe(true);
    preference = "last";
    expect(source.openOnDraft?.()).toBe(false);
  });

  it("names its Settings row for the search, and the row carries that anchor", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const { registry } = createKitHarness(undefined, undefined, { environments });
    registry.activate(environmentsExtension);
    const named = registry.getSettingsSections("threads").flatMap((section) => section.rows ?? []);
    expect(named.map((entry) => entry.label)).toContain("Run on");
    render(withSettings(<RunOnDefaultRow />));
    for (const entry of named) expect(document.getElementById(entry.id), entry.id).toBeTruthy();
  });

  it("asks nothing when there is only one machine", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: true });
    expect(createRunOnSource(environments, undefined, undefined, () => "ask").openOnDraft?.()).toBe(false);
  });

  it("brings a new draft home once when This machine is the persisted default", () => {
    const { environments } = fakeEnvironments({ shown: "studio", environments: [laptop, studio], secureStorage: true });
    const Control = createRunOnControl(environments, undefined, undefined, () => "this");
    const actions = fakeActions({ activeThread: () => ({ draftPending: true }), composerDraft: () => "Keep this draft" });
    const { rerender } = render(<Control actions={actions} />);
    expect(environments.open).toHaveBeenCalledWith("laptop", { newThread: { draft: "Keep this draft" } });
    rerender(<Control actions={actions} />);
    expect(environments.open).toHaveBeenCalledTimes(1);
  });

  it("moves a draft and its text to another machine, into its latest project", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio, attic], secureStorage: true });
    const Control = createRunOnControl(environments);
    const setComposerDraft = vi.fn();
    const actions = fakeActions({ activeThread: () => ({ draftPending: true }), composerDraft: () => "Refactor the parser", setComposerDraft });
    render(<Control actions={actions} />);
    fireEvent.click(screen.getByRole("button", { name: "Run on laptop" }));
    const offline = row(/attic/u);
    expect(offline.getAttribute("aria-disabled") ?? String((offline as HTMLButtonElement).disabled)).toMatch(/true/u);
    fireEvent.click(row(/studio/u));
    expect(environments.open).toHaveBeenCalledWith("studio", { newThread: { draft: "Refactor the parser", workspaceId: "ws-api" } });
    expect(setComposerDraft).toHaveBeenCalledWith("");
  });

  it("does not start a thread on a machine that paired this machine Read only, and says why", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, { ...studio, readOnly: true }], secureStorage: true });
    const Control = createRunOnControl(environments);
    render(<Control actions={fakeActions({ activeThread: () => ({ draftPending: true }), composerDraft: () => "x" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Run on laptop" }));
    const item = row(/studio/u);
    expect(item.getAttribute("aria-disabled") ?? String((item as HTMLButtonElement).disabled)).toMatch(/true/u);
    expect(item.textContent).toMatch(/Read only: studio lets this machine look/u);
    fireEvent.click(item);
    expect(environments.open).not.toHaveBeenCalled();
  });

  it("leads every new thread, one machine too, and is not offered for a started thread", () => {
    const one = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: true });
    const Control = createRunOnControl(one.environments);
    const { container, rerender } = render(<Control actions={fakeActions({ activeThread: () => ({ draftPending: true }) })} />);
    fireEvent.click(screen.getByRole("button", { name: "Run on laptop" }));
    expect(row(/laptop/u).textContent).toContain("this machine · idle");
    fireEvent.click(screen.getByRole("button", { name: "Run on laptop" }));
    const two = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const Started = createRunOnControl(two.environments);
    rerender(<Started actions={fakeActions({ activeThread: () => ({ draftPending: false, sessionId: "s" }) })} snapshot={{ messages: [{ id: "m" }], isStreaming: false } as never} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("Run on: a machine without the project", () => {
  const tauHere = "/work/tau";
  const rex = machine("rex", { projects: [{ name: "api", lastOpenedAt: 1, workspaceId: "ws-api" }, { name: "tau-checkout", lastOpenedAt: 2, workspaceId: "ws-tau" }] });

  it("finds the project there by its repository, not by its folder's name", () => {
    const keys = { "ws-api": "key-api", "ws-tau": "key-tau" };
    expect(matchProject(rex, tauHere, "key-tau", keys)).toEqual({ found: true, workspaceId: "ws-tau" });
    // The same folder name with another repository is not this project.
    expect(matchProject(machine("rex", { projects: [{ name: "tau", lastOpenedAt: 1, workspaceId: "ws-x" }] }), tauHere, "key-tau", { "ws-x": "key-other" })).toEqual({ found: false });
    // Where a side cannot say, the folder's name decides, as before.
    expect(matchProject(machine("rex", { projects: [{ name: "tau", lastOpenedAt: 1, workspaceId: "ws-x" }] }), tauHere, null, undefined)).toEqual({ found: true, workspaceId: "ws-x" });
  });

  function bringingFor(keysThere: Record<string, string | null>, keyHere: string | null = "key-tau") {
    const { environments: base } = fakeEnvironments({ shown: "laptop", environments: [laptop, rex], secureStorage: true });
    const readExtension = vi.fn(async () => keysThere);
    const environments = { ...base, readExtension };
    const remoteWork = { invoke: vi.fn(async () => ({ [tauHere]: keyHere })), onEvent: vi.fn(() => () => undefined) } as unknown as HostExtensionClient;
    const bringing = { identities: createProjectIdentities(environments, remoteWork), choice: createBringChoice() };
    const host = { invoke: vi.fn(async () => ({ available: true, machines: [{ id: "rex", name: "rex", status: "connected" }] })), onEvent: vi.fn(() => () => undefined) } as unknown as HostExtensionClient;
    return { environments, bringing, remoteWork, readExtension, host };
  }

  it("reads a remote draft's identity on its source and copies it to the selected local home before starting", async () => {
    const { environments, bringing, remoteWork, readExtension, host } = bringingFor({ "ws-tau": "key-tau" });
    bringing.identities.ask(environments.getSnapshot()!, "/rex/tau", "ws-tau");
    await waitFor(() => expect(bringing.identities.movable("/rex/tau", "ws-tau")).toBe(true));
    expect(readExtension).toHaveBeenCalledWith("rex", REMOTE_WORK_EXTENSION_ID, "project-identities", { workspaces: ["ws-tau"] });
    expect(remoteWork.invoke).not.toHaveBeenCalledWith("project-identities", { workspaces: ["/rex/tau"] });
    expect(bringing.identities.match(rex, "/rex/tau", "ws-tau")).toEqual({ found: true, workspaceId: "ws-tau" });
    vi.mocked(host.invoke).mockResolvedValue({ sessionId: "t-local", path: "/sessions/t-local", local: true });
    const actions = fakeActions({ switchSession: vi.fn(async () => true) });
    const event = { prompt: "Fix it", projectPath: "/rex/tau", workspaceId: "ws-tau", preparing: vi.fn(), alternate: false, runtime: "pi", attachments: 0 };
    await expect(createBringProjectHook(bringing.choice, remoteWork, environments, host).claimNewThread!(event, actions)).resolves.toBe(true);
    expect(host.invoke).toHaveBeenCalledWith("start-project", { sourceMachine: "rex", workspaceId: "ws-tau", machine: "laptop", prompt: "Fix it", backend: "pi" });
    expect(actions.switchSession).toHaveBeenCalledWith("/sessions/t-local");
    expect(environments.open).not.toHaveBeenCalled();
    const failed = new Error("rex is offline");
    vi.mocked(host.invoke).mockRejectedValueOnce(failed);
    bringing.choice.set({ machine: "laptop", machineName: "laptop", projectPath: "/rex/tau" });
    await expect(createBringProjectHook(bringing.choice, remoteWork, environments, host).claimNewThread!(event, actions)).rejects.toBe(failed);
    expect(bringing.choice.get()?.machine).toBe("laptop");
    expect(actions.switchSession).toHaveBeenCalledOnce();
  });

  it("keeps the draft here and says the project goes along, then names that machine on the pill", async () => {
    const { environments, bringing, host } = bringingFor({ "ws-api": "key-api", "ws-tau": "key-other" });
    const Control = createRunOnControl(environments, host, bringing, () => "ask");
    render(<Control actions={fakeActions({ activeThread: () => ({ draftPending: true, cwd: tauHere }), composerDraft: () => "Fix it" })} />);
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Run on laptop" }));
    await waitFor(() => expect(row(/rex/u).textContent).toContain("Tau takes tau along"));
    fireEvent.click(row(/rex/u));
    expect(environments.open).not.toHaveBeenCalled();
    expect(bringing.choice.get()).toEqual({ machine: "rex", machineName: "rex", projectPath: tauHere });
    expect(screen.getByRole("button", { name: "Run on rex" })).toBeTruthy();
    // Back to this machine forgets it.
    fireEvent.click(screen.getByRole("button", { name: "Run on rex" }));
    fireEvent.click(row(/laptop/u));
    expect(bringing.choice.get()).toBeUndefined();
  });

  it("moves into that machine's checkout of the same repository, whatever its folder is called", async () => {
    const { environments, bringing } = bringingFor({ "ws-api": "key-api", "ws-tau": "key-tau" });
    const Control = createRunOnControl(environments, undefined, bringing);
    render(<Control actions={fakeActions({ activeThread: () => ({ draftPending: true, cwd: tauHere }), composerDraft: () => "Fix it" })} />);
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Run on laptop" }));
    expect(row(/rex/u).textContent).not.toContain("along");
    fireEvent.click(row(/rex/u));
    expect(environments.open).toHaveBeenCalledWith("rex", { newThread: { draft: "Fix it", workspaceId: "ws-tau" } });
  });

  it("does not offer to take a project that is no repository with a commit", async () => {
    const { environments, bringing, host } = bringingFor({ "ws-api": "key-api" }, null);
    const Control = createRunOnControl(environments, host, bringing);
    render(<Control actions={fakeActions({ activeThread: () => ({ draftPending: true, cwd: tauHere }), composerDraft: () => "Fix it" })} />);
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Run on laptop" }));
    expect(row(/rex/u).textContent).not.toContain("along");
  });

  it("records a connected-agent checkout choice and opens the proxy only after its row arrives", async () => {
    const { environments, bringing, remoteWork, host } = bringingFor({ "ws-api": "key-api", "ws-tau": "key-tau" });
    const Control = createRunOnControl(environments, host, bringing);
    const actions = fakeActions({ activeThread: () => ({ draftPending: true, cwd: tauHere }), composerDraft: () => "Fix it", switchSession: vi.fn(async () => true) });
    render(<Control actions={actions} />);
    await waitFor(() => expect(remoteWork.invoke).toHaveBeenCalled());
    await waitFor(() => expect(host.invoke).toHaveBeenCalledWith("agents"));
    await waitFor(() => expect(bringing.identities.match(rex, tauHere)).toEqual({ found: true, workspaceId: "ws-tau" }));
    fireEvent.click(screen.getByRole("button", { name: "Run on laptop" }));
    await waitFor(() => expect(row(/rex/u).textContent).not.toContain("moves this window"));
    fireEvent.click(row(/rex/u));
    expect(bringing.choice.get()).toEqual({ machine: "rex", machineName: "rex", projectPath: tauHere, workspaceId: "ws-tau" });
    expect(environments.open).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Run on rex" })).toBeTruthy();
    const threads = new ThreadStore();
    bringing.choice.bindThreads(threads);
    vi.mocked(host.invoke).mockResolvedValue({ sessionId: "t9", path: "/remote/t9" });
    const event = { prompt: "Fix it", projectPath: tauHere, preparing: vi.fn(), alternate: false, runtime: "codex", attachments: 0, thinkingLevel: "high", mode: "plan" };
    const hook = createBringProjectHook(bringing.choice, remoteWork, environments, host);
    const pending = hook.claimNewThread!(event, actions);
    await waitFor(() => expect(host.invoke).toHaveBeenCalledWith("start-there", { machine: "rex", workspaceId: "ws-tau", sourceWorkspace: tauHere, prompt: "Fix it", backend: "codex", thinkingLevel: "high", mode: "plan" }));
    expect(actions.switchSession).not.toHaveBeenCalled();
    act(() => threads.applyThreadIndex({ projects: [], sessions: [{ id: "rex~t9", path: "tau-thread:machine:rex~t9", title: "Fix it", projectPath: "/rex/tau", projectName: "tau", messageCount: 1, modifiedAt: 1, backendKind: "machine" }] }));
    await expect(pending).resolves.toBe(true);
    expect(actions.switchSession).toHaveBeenCalledExactlyOnceWith("tau-thread:machine:rex~t9");
    expect(environments.open).not.toHaveBeenCalled();
  });

  it("shows a delayed-index notice after a successful remote start without creating a local thread", async () => {
    vi.useFakeTimers();
    try {
      const { environments, bringing, remoteWork, host } = bringingFor({});
      bringing.choice.bindThreads(new ThreadStore());
      bringing.choice.set({ machine: "rex", machineName: "rex", projectPath: tauHere, workspaceId: "ws-tau" });
      vi.mocked(host.invoke).mockResolvedValue({ sessionId: "t9", path: "/remote/t9" });
      const toast = vi.fn();
      const actions = fakeActions({ toast, switchSession: vi.fn() });
      const pending = createBringProjectHook(bringing.choice, remoteWork, environments, host).claimNewThread!({ prompt: "x", projectPath: tauHere, preparing: vi.fn(), alternate: false, runtime: "pi", attachments: 0 }, actions);
      await vi.advanceTimersByTimeAsync(5000);
      await expect(pending).resolves.toBe(true);
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Started on rex; it shows in the list in a moment." }));
      expect(actions.switchSession).not.toHaveBeenCalled();
      expect(environments.open).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("starts the thread there with the project when the prompt is sent, and says when it runs or why not", async () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, rex], secureStorage: true });
    let emit!: (payload: unknown) => void;
    const remoteWork = {
      invoke: vi.fn(async () => ({ id: "l1", machine: "rex", machineName: "rex", status: "sending" })),
      onEvent: vi.fn((_name: string, listener: (payload: unknown) => void) => { emit = listener; return () => undefined; }),
    } as unknown as HostExtensionClient;
    const choice = createBringChoice();
    const hook = createBringProjectHook(choice, remoteWork, { ...environments, watchThread: vi.fn() });
    const toast = vi.fn();
    const actions = fakeActions({ toast });
    const event = { prompt: "Fix it", projectPath: tauHere, preparing: vi.fn(), alternate: false, runtime: "codex", attachments: 0, model: { provider: "openai", id: "gpt" } };
    // Nothing chosen: the thread starts here as ever.
    await expect(hook.claimNewThread!(event, actions)).resolves.toBe(false);
    choice.set({ machine: "rex", machineName: "rex", projectPath: tauHere });
    const attachments = [{ kind: "image" as const, name: "shot.png", mimeType: "image/png", data: "AA==", size: 1 }];
    await expect(hook.claimNewThread!({ ...event, attachments: 1, promptAttachments: attachments }, actions)).resolves.toBe(true);
    expect(remoteWork.invoke).toHaveBeenCalledWith("thread-start", { machine: "rex", cwd: tauHere, prompt: "Fix it", backend: "codex", model: { provider: "openai", id: "gpt" }, attachments });
    expect(event.preparing).toHaveBeenCalledWith("Taking tau to rex…");
    expect(choice.get()).toBeUndefined();
    emit({ id: "l1", machine: "rex", machineName: "rex", status: "starting" });
    expect(toast).not.toHaveBeenCalled();
    emit({ id: "l1", machine: "rex", machineName: "rex", status: "running", thread: "t9" });
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "success", title: "Runs on rex" }));
  });

  it("says why when the thread never starts there", async () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, rex], secureStorage: true });
    let emit!: (payload: unknown) => void;
    const remoteWork = {
      invoke: vi.fn(async () => ({ id: "l2", machine: "rex", machineName: "rex", status: "sending" })),
      onEvent: vi.fn((_name: string, listener: (payload: unknown) => void) => { emit = listener; return () => undefined; }),
    } as unknown as HostExtensionClient;
    const choice = createBringChoice();
    choice.set({ machine: "rex", machineName: "rex", projectPath: tauHere });
    const toast = vi.fn();
    await createBringProjectHook(choice, remoteWork, environments).claimNewThread!({ prompt: "x", projectPath: tauHere, preparing: vi.fn(), alternate: false, runtime: "pi", attachments: 0 }, fakeActions({ toast }));
    emit({ id: "l2", machine: "rex", machineName: "rex", status: "failed", error: "rex has no git." });
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error", description: "rex has no git." }));
  });
});

describe("Run on, as in the design", () => {
  it("says per machine whether it is this one, online or offline, and how busy", () => {
    expect(runOnDetail(laptop, 0)).toBe("this machine · idle");
    expect(runOnDetail(studio, 0)).toBe("online · 1 running");
    expect(runOnDetail(machine("box"), 0)).toBe("online · idle");
    expect(runOnDetail(attic, 60_000)).toBe(statusText(attic, 60_000));
  });

  it("lists Automatic and every machine, the one it runs on checked without a badge, one out of reach faded with why (design 1k)", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio, attic], secureStorage: true });
    const RunOn = createRunOnControl(environments, { invoke: vi.fn(async () => undefined), onEvent: vi.fn(() => () => undefined) } as never);
    render(<RunOn actions={fakeActions({ activeThread: () => ({ draftPending: true }) })} />);
    fireEvent.click(screen.getByRole("button", { name: "Run on laptop" }));
    const rows = within(screen.getByRole("group", { name: "Machines" })).getAllByRole("button") as HTMLButtonElement[];
    expect(rows.map((entry) => [entry.textContent, entry.getAttribute("aria-pressed"), entry.disabled])).toEqual([
      [expect.stringMatching(/^Automatic/u), "false", false],
      ["laptopthis machine · idle", "true", false],
      ["studioonline · 1 running · moves this window there", "false", false],
      [expect.stringMatching(/^atticOffline/u), "false", true],
    ]);
    expect(rows[1]!.querySelector("b, .machine-badge")).toBeNull();
    // Opening asks the machine out of reach again.
    expect(environments.retry).toHaveBeenCalledWith("attic");
  });
});

describe("Settings → Machines", () => {
  it("adds a machine and shows the code to compare while its owner decides", async () => {
    const { environments, set } = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: true });
    let finish: (value: Awaited<ReturnType<PlatformEnvironments["pair"]>>) => void = () => undefined;
    environments.pair.mockImplementation(() => new Promise<EnvironmentPairResult>((resolve) => { finish = resolve; }));
    const Page = createMachinesPage(environments);
    render(withSettings(<Page />));
    fireEvent.change(screen.getByLabelText("Pairing link or address"), { target: { value: "studio.local:7788" } });
    fireEvent.click(screen.getByRole("button", { name: "Add machine" }));
    expect(environments.pair).toHaveBeenCalledWith({ text: "studio.local:7788" });
    set({ shown: "laptop", environments: [laptop], secureStorage: true, pairing: { address: "wss://studio.local:7788/", state: "waiting", verification: "482913" } });
    expect(screen.getByText("482 913")).toBeTruthy();
    await act(async () => { finish({ state: "added", environment: studio }); });
    expect(screen.getByText(/studio was added/u)).toBeTruthy();
  });

  it("answers Add machine with an empty field: says what to paste and puts the cursor there", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: true });
    const Page = createMachinesPage(environments);
    render(withSettings(<Page />));
    const button = screen.getByRole("button", { name: "Add machine" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(environments.pair).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toMatch(/Paste the pairing link/u);
    const field = screen.getByLabelText("Pairing link or address");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "studio.local" } });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says why Add machine is off where nothing can keep another machine's key", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: false });
    const Page = createMachinesPage(environments);
    render(withSettings(<Page />));
    const button = screen.getByRole("button", { name: "Add machine" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.closest("[data-tooltip]")?.getAttribute("data-tooltip")).toMatch(/no encrypted storage/u);
  });

  it("says so when the other owner declines", async () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: true });
    environments.pair.mockResolvedValue({ state: "denied" });
    const Page = createMachinesPage(environments);
    render(withSettings(<Page />));
    fireEvent.change(screen.getByLabelText("Pairing link or address"), { target: { value: "studio.local" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add machine" })); });
    expect(screen.getByRole("status").textContent).toMatch(/declined/u);
  });

  it("finds machines on this network and adds one with its record's pin", async () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const host = (id: string, name: string, patch: Partial<DiscoveredHost> = {}): DiscoveredHost => ({
      name, hostId: id, fingerprint: "AB:".repeat(31) + "AB", port: 47788, addresses: ["192.168.1.9"], endpoints: [{ url: "https://192.168.1.9:47788/", kind: "lan" }], ...patch,
    });
    environments.discover.mockResolvedValue({ serviceType: "_tau-test._tcp", hosts: [host("attic-id", "Attic"), host("studio", "Studio"), host("laptop", "Laptop", { self: true })] });
    const Page = createMachinesPage(environments);
    render(withSettings(<Page />));
    // Nothing is looked for until asked: looking is what makes macOS ask about the local network.
    expect(environments.discover).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Find machines" })); });
    expect(screen.getByText("Added")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Add [A-Z]/u }).map((button) => button.getAttribute("aria-label"))).toEqual(["Add Attic"]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add Attic" })); });
    expect(environments.pair).toHaveBeenCalledWith({ nearby: "attic-id" });
    expect(screen.getByText(/studio was added/u)).toBeTruthy();
  });

  it("keeps the choice to show the last machine again at start", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: true });
    const Page = createMachinesPage(environments);
    render(withSettings(<Page />));
    fireEvent.click(screen.getByRole("switch", { name: "Show the last machine again" }));
    expect(environments.setPreferences).toHaveBeenCalledWith({ reopenShown: true });
  });

  it("draws the sections other extensions attach to it, below its own", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: true });
    const { registry } = createKitHarness();
    registry.activate({
      id: "guest.sections",
      name: "Guest",
      activate: (plugin) => { plugin.registerSettingsSection({ id: "guest.machines", page: MACHINES_SETTINGS_PAGE, Component: () => <h2>Attached to Machines</h2> }); },
    });
    const Page = createMachinesPage(environments);
    render(<WorkbenchShellContext.Provider value={{ registry }}>{withSettings(<Page />)}</WorkbenchShellContext.Provider>);
    const attached = screen.getByRole("heading", { level: 2, name: "Attached to Machines" });
    const own = screen.getByRole("heading", { level: 2, name: "At start" });
    expect(own.compareDocumentPosition(attached) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("removes a machine after asking", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const Page = createMachinesPage(environments);
    render(withSettings(<Page />));
    fireEvent.click(screen.getByRole("button", { name: "Remove studio" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    expect(environments.remove).toHaveBeenCalledWith("studio");
  });

  it("says so when a machine was not removed or renamed", async () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    environments.remove.mockRejectedValue(new Error("The window did not answer."));
    environments.rename.mockRejectedValue(new Error("Name taken."));
    const Page = createMachinesPage(environments);
    render(withSettings(<Page />));
    fireEvent.click(screen.getByRole("button", { name: "Remove studio" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    expect((await screen.findByRole("alert")).textContent).toBe("studio was not removed: The window did not answer.");
    fireEvent.click(screen.getByRole("button", { name: "Rename studio" }));
    fireEvent.change(screen.getByLabelText("Name for studio"), { target: { value: "attic" } });
    fireEvent.submit(screen.getByLabelText("Name for studio").closest("form")!);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("studio was not renamed: Name taken."));
    expect(environments.rename).toHaveBeenCalledTimes(1);
  });

  it("puts the name back on Escape instead of saving it", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const Page = createMachinesPage(environments);
    render(withSettings(<Page />));
    fireEvent.click(screen.getByRole("button", { name: "Rename studio" }));
    const field = screen.getByLabelText("Name for studio");
    fireEvent.change(field, { target: { value: "attic" } });
    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.blur(field);
    expect(screen.queryByLabelText("Name for studio")).toBeNull();
    expect(environments.rename).not.toHaveBeenCalled();
  });

  it("tells loading, a failure and a window without a list apart", async () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: true });
    let error: { unsupported: boolean; message: string } | undefined;
    const listeners = new Set<() => void>();
    const reload = vi.fn(() => { error = undefined; listeners.forEach((listener) => listener()); });
    const missing: PlatformEnvironments = {
      ...environments,
      getSnapshot: () => undefined,
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      loadError: () => error,
      reload,
    };
    const Page = createMachinesPage(missing);
    render(withSettings(<Page />));
    expect(screen.getByRole("status", { name: "Loading machines" })).toBeTruthy();
    error = { unsupported: false, message: "The window did not answer." };
    act(() => listeners.forEach((listener) => listener()));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/The machines did not load.*The window did not answer\./u);
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(reload).toHaveBeenCalledOnce();
    await screen.findByRole("status", { name: "Loading machines" });
    error = { unsupported: true, message: "Only a desktop window keeps a list of machines." };
    act(() => listeners.forEach((listener) => listener()));
    await screen.findByText(/This window keeps no list of machines/u);
  });

  it("chooses how to connect with the app's own select", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: true });
    const Page = createMachinesPage(environments);
    render(withSettings(<Page />));
    const method = screen.getByRole("combobox", { name: "Connection method" });
    expect(method.closest(".tau-select")).toBeTruthy();
    fireEvent.change(method, { target: { value: "ssh" } });
    expect(screen.getByLabelText("SSH target")).toBeTruthy();
  });
});

describe("Settings → Machines: this machine's agents", () => {
  function agentsHost(machines: Array<{ id: string; name: string; status: "connected" | "refused"; detail?: string }>, answers: Record<string, (input: unknown) => unknown> = {}) {
    let emit: ((payload: unknown) => void) | undefined;
    const host = {
      invoke: vi.fn(async (command: string, input?: unknown) => {
        if (answers[command]) return answers[command](input);
        // Load and readiness stay unanswered unless a test gives them.
        return command === "agents" ? { available: true, machines } : new Promise(() => undefined);
      }),
      onEvent: vi.fn((_name: string, listener: (payload: unknown) => void) => { emit = listener; return () => undefined; }),
    };
    return { host, emit: (payload: unknown) => act(() => emit?.(payload)) };
  }

  it("shows whether they may work on each machine, and turns them on there with a code to compare", async () => {
    const { environments, set } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    let finish: (value: { state: "on" }) => void = () => undefined;
    const setAgents = vi.fn(() => new Promise<{ state: "on" }>((resolve) => { finish = resolve; }));
    const { host, emit } = agentsHost([]);
    const Page = createMachinesPage({ ...environments, setAgents }, host);
    render(withSettings(<Page />));
    await act(async () => undefined);
    const toggle = screen.getByRole("switch", { name: "This machine's agents may work on studio" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    // This machine has no switch of its own.
    expect(screen.queryByRole("switch", { name: /work on laptop/u })).toBeNull();
    fireEvent.click(toggle);
    expect(setAgents).toHaveBeenCalledWith("studio", true);
    set({ shown: "laptop", environments: [laptop, studio], secureStorage: true, pairing: { address: "studio", state: "waiting", verification: "112233" } });
    expect(screen.getByText("112 233")).toBeTruthy();
    await act(async () => { finish({ state: "on" }); });
    emit({ available: true, machines: [{ id: "studio", name: "studio", status: "connected", roundTripMs: 7 }] });
    expect(screen.getByRole("switch", { name: "This machine's agents may work on studio" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(/agents may work here · connected · 7 ms/u)).toBeTruthy();
  });

  it("says when the other machine refuses them, and turns them off", async () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const setAgents = vi.fn(async () => ({ state: "off" as const }));
    const { host } = agentsHost([{ id: "studio", name: "studio", status: "refused", detail: "revoked there" }]);
    const Page = createMachinesPage({ ...environments, setAgents }, host);
    render(withSettings(<Page />));
    await act(async () => undefined);
    expect(screen.getByText(/refused: revoked there/u)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("switch", { name: "This machine's agents may work on studio" })); });
    expect(setAgents).toHaveBeenCalledWith("studio", false);
  });

  it("asks for them when adding a machine unless told not to, and says when they were not let in", async () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop], secureStorage: true });
    environments.pair.mockResolvedValue({ state: "added", environment: studio, agents: { added: false, message: "studio runs a Tau that pairs no agents." } });
    const { host } = agentsHost([]);
    const Page = createMachinesPage({ ...environments, setAgents: vi.fn() }, host);
    render(withSettings(<Page />));
    await act(async () => undefined);
    fireEvent.change(screen.getByLabelText("Pairing link or address"), { target: { value: "studio.local" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add machine" })); });
    expect(environments.pair).toHaveBeenLastCalledWith({ text: "studio.local", agents: true });
    expect(screen.getByRole("status").textContent).toMatch(/not this machine's agents: studio runs a Tau/u);
    fireEvent.click(screen.getByRole("switch", { name: "This machine's agents may work there" }));
    fireEvent.change(screen.getByLabelText("Pairing link or address"), { target: { value: "attic.local" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add machine" })); });
    expect(environments.pair).toHaveBeenLastCalledWith({ text: "attic.local", agents: false });
  });

  it("shows how busy this machine and each machine its agents reach are, and what each could run", async () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio, attic], secureStorage: true });
    const GB = 1024 ** 3;
    const resources = (input: unknown): HostResources => (input as { machine: string }).machine === "studio"
      ? { sampledAt: 1, cpuCount: 2, cpuUtilization: 0.14, totalMemory: 8 * GB, availableMemory: 5.2 * GB, runningTurns: 1 }
      : { platform: "darwin", arch: "arm64", sampledAt: 1, cpuCount: 10, cpuUtilization: 0.5, totalMemory: 32 * GB, availableMemory: 20 * GB, runningTurns: 0, onBattery: true };
    const readiness = (): HostReadiness => ({
      checkedAt: 1,
      runtimes: [
        { kind: "pi", label: "Pi", state: "ready", models: 3, account: "me@example.com" },
        { kind: "codex", label: "Codex", state: "sign-in-required", note: "Codex is not signed in." },
        { kind: "claude-code", label: "Claude Code", state: "not-installed" },
      ],
      git: { version: "2.34.1", mergeTree: false },
      disk: { path: "/home/rex/.tau", free: 41 * GB, total: 100 * GB },
      display: { kind: "invisible", name: ":99" },
    });
    const { host } = agentsHost([
      { id: "studio", name: "studio", status: "connected" },
      { id: "attic", name: "attic", status: "refused", detail: "revoked" },
    ], { resources, readiness });
    const Page = createMachinesPage({ ...environments, setAgents: vi.fn() }, host);
    render(withSettings(<Page />));
    await act(async () => undefined);
    const studioHealth = within(screen.getByRole("group", { name: "How studio is doing" }));
    expect(studioHealth.getByText("2 cores · CPU 14 % · 5.2 GB of 8.0 GB free · 1 turn running")).toBeTruthy();
    expect(studioHealth.getByRole("img", { name: "Pi · ready (3 models) · me@example.com" })).toBeTruthy();
    expect(studioHealth.getByRole("img", { name: "Codex · not signed in" })).toBeTruthy();
    expect(studioHealth.getByRole("img", { name: "Claude Code · not installed" })).toBeTruthy();
    expect(studioHealth.getByText("1 of 3 ready · Git 2.34.1 · 41.0 GB free for worktrees · Invisible display :99")).toBeTruthy();
    expect(studioHealth.getByText(/older than 2\.38/u)).toBeTruthy();
    // This machine answers its own host.
    expect(within(screen.getByRole("group", { name: "How laptop is doing" })).getByText(/macOS arm64 · 10 cores · CPU 50 % · 20.0 GB of 32.0 GB free · idle · on battery/u)).toBeTruthy();
    // A machine whose agents' key is refused is not asked.
    expect(screen.queryByRole("group", { name: "How attic is doing" })).toBeNull();
    expect(host.invoke).not.toHaveBeenCalledWith("resources", { machine: "attic" });
    const asked = host.invoke.mock.calls.length;
    await act(async () => { studioHealth.getByRole("button", { name: "Check again" }).click(); });
    expect(host.invoke.mock.calls.slice(asked)).toEqual([["resources", { machine: "studio" }], ["readiness", { machine: "studio" }]]);
  });

  it("says what it could not learn about a machine", async () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const { host } = agentsHost([{ id: "studio", name: "studio", status: "connected" }], {
      resources: () => { throw new Error("rex is offline."); },
      readiness: () => { throw new Error("readiness: unknown method"); },
    });
    const Page = createMachinesPage({ ...environments, setAgents: vi.fn() }, host);
    render(withSettings(<Page />));
    await act(async () => undefined);
    const health = within(screen.getByRole("group", { name: "How studio is doing" }));
    expect(health.getByText("Load unknown: rex is offline.")).toBeTruthy();
    expect(health.getByText("Readiness unknown: readiness: unknown method")).toBeTruthy();
  });

  it("offers nothing about agents while the page shows another machine", async () => {
    const { environments } = fakeEnvironments({ shown: "studio", environments: [laptop, studio], secureStorage: true });
    const { host } = agentsHost([]);
    const Page = createMachinesPage({ ...environments, shownElsewhere: "studio", setAgents: vi.fn() }, host);
    render(withSettings(<Page />));
    await act(async () => undefined);
    expect(screen.queryByRole("switch", { name: /agents/u })).toBeNull();
    expect(host.invoke).not.toHaveBeenCalled();
  });
});

describe("a machine's status", () => {
  it("reads as the dot's tooltip, and says why its threads cannot open", () => {
    const now = 3 * 60 * 60_000;
    expect(statusText(studio, now)).toBe("Connected · 4 ms");
    expect(statusText(attic, now)).toBe("Offline · last seen 3h ago");
    expect(statusText({ ...studio, notice: "Port 4721 was in use by another program, now using 4733." }, now)).toBe("Connected · 4 ms · Port 4721 was in use by another program, now using 4733.");
    expect(statusText({ ...attic, status: "refused", detail: "revoked", notice: "ignored" }, now)).toBe("Refused · revoked");
    expect(unavailableReason(attic, now)).toBe("attic is offline (last seen 3h ago).");
    expect(unavailableReason(studio, now)).toBeUndefined();
    expect(otherMachines({ shown: "studio", environments: [studio, attic, laptop], secureStorage: true }).map((entry) => entry.id)).toEqual(["laptop", "attic"]);
  });
});

describe("arriving on a machine", () => {
  const wait = async () => undefined;

  it("opens the thread once the page knows it", async () => {
    const switchSession = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await followArrival({ thread: { path: "/s/1" } }, { actions: fakeActions({ switchSession }), wait })).toBe(true);
    expect(switchSession).toHaveBeenCalledTimes(2);
  });

  it("opens a draft in the project it was sent to, with the text", async () => {
    let pending = false;
    const newSession = vi.fn(() => { pending = true; });
    let text = "";
    // The first text is lost to the composer mounting, as in the app.
    const setComposerDraft = vi.fn((value: string) => { if (setComposerDraft.mock.calls.length > 1) text = value; });
    const actions = fakeActions({ newSession, setComposerDraft, composerDraft: () => text, activeThread: () => pending ? { draftPending: true, workspaceId: "ws-api" } : undefined });
    expect(await followArrival({ newThread: { draft: "hello", workspaceId: "ws-api" } }, { actions, wait })).toBe(true);
    expect(newSession).toHaveBeenCalledWith({ workspace: "ws-api" });
    expect(setComposerDraft).toHaveBeenCalledTimes(2);
    expect(text).toBe("hello");
  });
});

describe("a draft sent to a machine that shows its first-start setup", () => {
  afterEach(() => setClientStorage(undefined));

  it("stops while the workbench is away and does not start a thread behind the setup", async () => {
    const newSession = vi.fn();
    const actions = fakeActions({ newSession, activeThread: () => undefined });
    expect(await followArrival({ newThread: { draft: "hello" } }, { actions, wait: async () => undefined, shown: () => false })).toBe(false);
    expect(newSession).not.toHaveBeenCalled();
  });

  it("keeps the draft through the setup and puts it in the composer after", async () => {
    const storage = createMemoryStorage();
    setClientStorage(storage);
    const { environments } = fakeEnvironments({ shown: "studio", environments: [laptop, studio], secureStorage: true });
    environments.takeArrival.mockResolvedValueOnce({ newThread: { draft: "hello", workspaceId: "ws-api" } } as never);
    let setupDone = false;
    let pending = false;
    let text = "";
    const actions = fakeActions({
      newSession: vi.fn(() => { if (setupDone) pending = true; }),
      activeThread: () => pending ? { draftPending: true, workspaceId: "ws-api" } as never : undefined,
      setComposerDraft: vi.fn((value: string) => { text = value; }),
      composerDraft: () => text,
      focusComposer: vi.fn(),
    });
    let release: () => void = () => undefined;
    const pause = () => new Promise<void>((resolve) => { release = resolve; });
    const Rail = createRailSection(environments, pause);
    const first = render(<Rail actions={actions} />);
    await vi.waitFor(() => expect(storage.get(ARRIVAL_KEY)).toBeTruthy());
    // The setup takes the window: the workbench and its rail go.
    first.unmount();
    await act(async () => { release(); });
    expect(readPendingArrival(storage.get(ARRIVAL_KEY))?.target).toEqual({ newThread: { draft: "hello", workspaceId: "ws-api" } });

    setupDone = true;
    render(<Rail actions={actions} />);
    await vi.waitFor(() => { release(); expect(text).toBe("hello"); });
    await vi.waitFor(() => { release(); expect(storage.get(ARRIVAL_KEY)).toBeNull(); });
    expect(environments.takeArrival).toHaveBeenCalledTimes(1);
  });

  it("follows once per mount, not once per render", async () => {
    setClientStorage(createMemoryStorage());
    const { environments } = fakeEnvironments({ shown: "studio", environments: [laptop, studio], secureStorage: true });
    environments.takeArrival.mockResolvedValueOnce({ thread: { path: "/s/1" } } as never);
    const switchSession = vi.fn(() => new Promise<boolean>(() => undefined));
    const Rail = createRailSection(environments, async () => undefined);
    const view = render(<Rail actions={fakeActions({ switchSession })} />);
    await vi.waitFor(() => expect(switchSession).toHaveBeenCalledTimes(1));
    for (let index = 0; index < 5; index += 1) view.rerender(<Rail actions={fakeActions({ switchSession })} />);
    await act(async () => undefined);
    expect(switchSession).toHaveBeenCalledTimes(1);
  });

  it("reads back only what it wrote", () => {
    expect(readPendingArrival(JSON.stringify({ machine: "m", target: { thread: { path: "/p" } } }))).toEqual({ machine: "m", target: { thread: { path: "/p" } } });
    expect(readPendingArrival("{")).toBeUndefined();
    expect(readPendingArrival(JSON.stringify({ target: { thread: { path: "/p" } } }))).toBeUndefined();
  });
});

describe("Run on for a thread nothing was sent in", () => {
  it("is offered, since the thread has not started anywhere yet", () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio], secureStorage: true });
    const Control = createRunOnControl(environments);
    render(<Control actions={fakeActions({ activeThread: () => ({ draftPending: false, sessionId: "s" }) })} snapshot={{ messages: [], isStreaming: false } as never} />);
    expect(screen.getByRole("button", { name: "Run on laptop" })).toBeTruthy();
  });
});

describe("Run on: Automatic", () => {
  const luna = { provider: "openai-codex", id: "gpt-5.6-luna" };
  const withApi = machine("studio", { projects: [{ name: "api", lastOpenedAt: 1, workspaceId: "ws-api" }] });
  const answer = { machine: "studio", reason: "studio has the most room: 45 (weight 50 · 2 cores · CPU 10 % · 50 % memory free); this machine 40.", machines: [] };
  const chooser = (reply: unknown = answer) => ({ invoke: vi.fn(async () => reply), onEvent: vi.fn(() => () => undefined) });
  const draft = { draftPending: true, cwd: "/work/api", backendKind: "pi", model: luna };
  let storage = createMemoryStorage();
  afterEach(() => { autoRunOn.set(false); setClientStorage(undefined); });
  const useStorage = () => { storage = createMemoryStorage(); setClientStorage(storage); };

  it("is chosen in the chip, stays for the next drafts, and says where the thread would go now", async () => {
    useStorage();
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, withApi], secureStorage: true });
    const host = chooser();
    const Control = createRunOnControl(environments, host);
    render(<Control actions={fakeActions({ activeThread: () => draft })} />);
    fireEvent.click(screen.getByRole("button", { name: "Run on laptop" }));
    fireEvent.click(row(/Automatic/u));
    expect(storage.get(RUN_ON_KEY)).toBe("auto");
    const chip = screen.getByRole("button", { name: "Run on Automatic" });
    await vi.waitFor(() => expect(chip.getAttribute("data-tooltip")).toMatch(/\nNow: studio\. studio has the most room: 45/u));
    expect(host.invoke).toHaveBeenCalledWith("choose-machine", { purpose: "thread", cwd: "/work/api", backend: "pi", model: "openai-codex/gpt-5.6-luna", machines: ["studio"] });
    // Picking a machine ends it.
    fireEvent.click(chip);
    fireEvent.click(row(/laptop/u));
    expect(storage.get(RUN_ON_KEY)).toBeNull();
    expect(screen.getByRole("button", { name: "Run on laptop" })).toBeTruthy();
  });

  it("applies to a new thread's draft only, not to a thread that exists and has no message yet", () => {
    useStorage();
    autoRunOn.set(true);
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, withApi], secureStorage: true });
    const host = chooser();
    const Control = createRunOnControl(environments, host);
    render(<Control actions={fakeActions({ activeThread: () => ({ draftPending: false, sessionId: "s", cwd: "/work/api" }) })} snapshot={{ messages: [], isStreaming: false } as never} />);
    fireEvent.click(screen.getByRole("button", { name: "Run on laptop" }));
    const item = row(/Automatic/u);
    expect(item.getAttribute("aria-disabled") ?? String((item as HTMLButtonElement).disabled)).toMatch(/true/u);
    expect(item.textContent).toMatch(/exists here already/u);
    expect(host.invoke).not.toHaveBeenCalledWith("choose-machine", expect.anything());
  });

  it("is not offered while the window shows another machine, whose host does not choose for this one", () => {
    useStorage();
    const { environments } = fakeEnvironments({ shown: "studio", environments: [laptop, withApi], secureStorage: true });
    const Control = createRunOnControl({ ...environments, shownElsewhere: "studio" }, chooser());
    render(<Control actions={fakeActions({ activeThread: () => draft })} />);
    fireEvent.click(screen.getByRole("button", { name: "Run on studio" }));
    expect(queryRow(/Automatic/u)).toBeNull();
  });

  const claim = (patch: Record<string, unknown> = {}) => ({
    prompt: "Fix the parser", projectPath: "/work/api", workspaceId: "ws-here", preparing: vi.fn(), alternate: false, model: luna, runtime: "pi", attachments: 0, ...patch,
  });

  it("chooses when the first prompt is sent, and carries it to the machine chosen, which sends it", async () => {
    useStorage();
    autoRunOn.set(true);
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, withApi], secureStorage: true });
    const host = chooser();
    const hook = createAutoRunOnHook(environments, host);
    const event = claim();
    expect(await hook.claimNewThread!(event, fakeActions())).toBe(true);
    expect(event.preparing).toHaveBeenCalledWith("Choosing a machine…");
    expect(environments.open).toHaveBeenCalledWith("studio", { newThread: { draft: "Fix the parser", send: true, workspaceId: "ws-api", model: luna } });
  });

  it("uses the same off-screen start and proxy switch for Automatic with connected agents", async () => {
    useStorage();
    autoRunOn.set(true);
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, withApi], secureStorage: true });
    const host = {
      invoke: vi.fn(async (command: string) => command === "agents" ? { available: true, machines: [{ id: "studio", name: "studio", status: "connected" }] } : command === "start-there" ? { sessionId: "t9", path: "/remote/t9" } : answer),
      onEvent: vi.fn(() => () => undefined),
    } as HostExtensionClient;
    const choice = createBringChoice();
    const threads = new ThreadStore();
    threads.applyThreadIndex({ projects: [], sessions: [{ id: "studio~t9", path: "tau-thread:machine:studio~t9", title: "Fix", projectPath: "/rex/api", projectName: "api", messageCount: 1, modifiedAt: 1, backendKind: "machine" }] });
    choice.bindThreads(threads);
    const remoteWork = { invoke: vi.fn(), onEvent: vi.fn(() => () => undefined) } as unknown as HostExtensionClient;
    const hook = createBringProjectHook(choice, remoteWork, environments, host);
    const actions = fakeActions({ switchSession: vi.fn(async () => true) });
    const attachments = [{ kind: "image" as const, name: "shot.png", mimeType: "image/png", data: "AA==", size: 1 }];
    expect(await createAutoRunOnHook(environments, host, undefined, { choice, hook }).claimNewThread!(claim({ attachments: 1, promptAttachments: attachments }), actions)).toBe(true);
    expect(host.invoke).toHaveBeenCalledWith("start-there", { machine: "studio", workspaceId: "ws-api", sourceWorkspace: "ws-here", prompt: "Fix the parser", backend: "pi", model: luna, attachments });
    expect(actions.switchSession).toHaveBeenCalledWith("tau-thread:machine:studio~t9");
    expect(environments.open).not.toHaveBeenCalled();
    expect(remoteWork.invoke).not.toHaveBeenCalled();
  });

  it("leaves the prompt here when this machine is chosen, and when it cannot go", async () => {
    useStorage();
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, withApi], secureStorage: true });
    const notify = vi.fn();
    // Not chosen: nothing is asked.
    const idle = chooser();
    expect(await createAutoRunOnHook(environments, idle).claimNewThread!(claim(), fakeActions({ notify }))).toBe(false);
    expect(idle.invoke).not.toHaveBeenCalled();
    autoRunOn.set(true);
    expect(await createAutoRunOnHook(environments, chooser({ ...answer, machine: null })).claimNewThread!(claim(), fakeActions({ notify }))).toBe(false);
    // No other machine has the project.
    const none = chooser();
    expect(await createAutoRunOnHook(environments, none).claimNewThread!(claim({ projectPath: "/work/web" }), fakeActions({ notify }))).toBe(false);
    expect(none.invoke).not.toHaveBeenCalled();
    await expect(createAutoRunOnHook(environments, chooser()).claimNewThread!(claim({ attachments: 1 }), fakeActions({ notify }))).rejects.toThrow("Enable this machine's agents");
    expect(environments.open).not.toHaveBeenCalled();
    environments.open.mockRejectedValueOnce(new Error("studio is not connected"));
    expect(await createAutoRunOnHook(environments, chooser()).claimNewThread!(claim(), fakeActions({ notify }))).toBe(false);
    expect(notify).toHaveBeenLastCalledWith("Could not move to the chosen machine (studio is not connected); this thread starts here.", "error");
    expect(environments.open).toHaveBeenCalledTimes(1);
  });

  it("sends an arriving prompt as the new thread's first, on the model it had", async () => {
    let pending = false;
    const setModel = vi.fn(async () => true);
    const submitPrompt = vi.fn(async () => true);
    const setComposerDraft = vi.fn();
    const actions = fakeActions({ newSession: vi.fn(() => { pending = true; }), activeThread: () => pending ? { draftPending: true, workspaceId: "ws-api" } : undefined, setModel, submitPrompt, setComposerDraft });
    expect(await followArrival({ newThread: { draft: "Fix the parser", workspaceId: "ws-api", send: true, model: luna } }, { actions, wait: async () => undefined })).toBe(true);
    expect(setModel).toHaveBeenCalledWith("openai-codex", "gpt-5.6-luna");
    expect(submitPrompt).toHaveBeenCalledWith("Fix the parser");
    expect(setComposerDraft).not.toHaveBeenCalled();
    expect(readPendingArrival(JSON.stringify({ machine: "studio", target: { newThread: { draft: "x", send: true, model: luna } } }))?.target).toEqual({ newThread: { draft: "x", send: true, model: luna } });
  });

  it("keeps an arriving prompt in the composer when it could not be sent", async () => {
    let text = "";
    const notify = vi.fn();
    const actions = fakeActions({
      activeThread: () => ({ draftPending: true }),
      submitPrompt: vi.fn(async () => false),
      setComposerDraft: vi.fn((value: string) => { text = value; }),
      composerDraft: () => text,
      notify,
    });
    expect(await followArrival({ newThread: { draft: "Fix the parser", send: true } }, { actions, wait: async () => undefined })).toBe(true);
    expect(text).toBe("Fix the parser");
    expect(notify).toHaveBeenCalledWith("The prompt did not go out here; it waits in the composer.");
  });
});

describe("Settings → Machines → Automatic", () => {
  it("weighs this machine and each machine its agents reach, 5 and 50 unless set", async () => {
    const { environments } = fakeEnvironments({ shown: "laptop", environments: [laptop, studio, attic], secureStorage: true });
    const host = {
      invoke: vi.fn(async (command: string) => (command === "agents" ? { available: true, machines: [{ id: "studio", name: "studio", status: "connected" }] } : new Promise(() => undefined))),
      onEvent: vi.fn(() => () => undefined),
    };
    let values: Record<string, string> = { "tau.environments.weights": JSON.stringify({ studio: 70 }) };
    const updateConfig = vi.fn(async (patch: { values?: Record<string, string> }) => { values = { ...values, ...patch.values }; return { values }; });
    const client = { hasCapability: () => true, isReadOnly: () => false, onConnectionState: () => () => undefined, getConfigLayers: async () => ({ host: { values } }), updateConfig, clearConfig: vi.fn() };
    const Page = createMachinesPage({ ...environments, setAgents: vi.fn() }, host);
    render(withSettings(<Page />, client));
    await vi.waitFor(() => expect((screen.getByRole("spinbutton", { name: "Weight of studio" }) as HTMLInputElement).value).toBe("70"));
    const here = screen.getByRole("spinbutton", { name: "Weight of laptop" }) as HTMLInputElement;
    expect(here.value).toBe("5");
    // attic's agents are not let in, so it cannot be measured.
    expect(screen.queryByRole("spinbutton", { name: "Weight of attic" })).toBeNull();
    fireEvent.change(here, { target: { value: "0" } });
    fireEvent.blur(here);
    await vi.waitFor(() => expect(updateConfig).toHaveBeenCalled());
    expect(JSON.stringify(updateConfig.mock.calls[0])).toContain(JSON.stringify(JSON.stringify({ studio: 70, laptop: 0 })));
    await vi.waitFor(() => expect(screen.getByText("Never chosen automatically.")).toBeTruthy());
    // Out of range stays in the field with the reason, and is not written.
    const other = screen.getByRole("spinbutton", { name: "Weight of studio" }) as HTMLInputElement;
    fireEvent.change(other, { target: { value: "140" } });
    fireEvent.blur(other);
    expect(other.value).toBe("140");
    expect(screen.getByRole("alert").textContent).toBe("Enter a number from 0 to 100.");
    expect(updateConfig).toHaveBeenCalledTimes(1);
  });
});


describe("setup for machines paired before the setup panel", () => {
  function bench(state: unknown, failed = false) {
    const initial: UiEnvironments = { environments: [laptop, studio, attic], shown: laptop.id, secureStorage: true };
    const { environments: base, set } = fakeEnvironments(initial);
    const readExtension = vi.fn(async () => { if (failed) throw new Error("offline"); return state; });
    const invokeExtension = vi.fn(async () => undefined);
    const environments = { ...base, readExtension, invokeExtension };
    const host = { invoke: vi.fn(async () => ({ available: false, machines: [] })), onEvent: () => () => undefined } as unknown as HostExtensionClient;
    const Page = createMachinesPage(environments, host);
    render(withSettings(<Page />));
    return { readExtension, invokeExtension, set, initial };
  }

  it("completes an unfinished wizard once for a connected machine with threads", async () => {
    const { readExtension, invokeExtension, set, initial } = bench({ completed: false, firstStart: false });
    await waitFor(() => expect(invokeExtension).toHaveBeenCalledWith(studio.id, "tau.onboarding", "complete"));
    expect(readExtension).toHaveBeenCalledWith(studio.id, "tau.onboarding", "state");
    set({ ...initial, environments: [...initial.environments] });
    await waitFor(() => expect(readExtension).toHaveBeenCalledTimes(1));
    expect(invokeExtension).toHaveBeenCalledTimes(1);
  });

  it("leaves completed onboarding alone", async () => {
    const { readExtension, invokeExtension } = bench({ completed: true, firstStart: false });
    await waitFor(() => expect(readExtension).toHaveBeenCalledTimes(1));
    expect(invokeExtension).not.toHaveBeenCalled();
  });

  it("silently leaves onboarding alone when the state cannot be read", async () => {
    const { readExtension, invokeExtension } = bench(undefined, true);
    await waitFor(() => expect(readExtension).toHaveBeenCalledTimes(1));
    expect(invokeExtension).not.toHaveBeenCalled();
  });
});
