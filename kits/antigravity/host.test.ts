import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostExtension, HostMcpConnection, HostRuntimeBackendProvider, RuntimeSessionInfo } from "tau/host-extension";
import { activateHostKit } from "../../src/main/test-support/host-kit-harness.js";
import { AcpRequestError } from "../_acp/client.js";
import createAntigravityHostExtension from "./host.js";
import { profileTokenPath } from "./profile.js";
import { AntigravitySessionStore } from "./session-store.js";
import type { AntigravitySessionLike } from "./thread-backend.js";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });

const TAU_SERVER: HostMcpConnection = { name: "tau", url: "http://127.0.0.1:4100/mcp", token: "secret", headers: { Authorization: "Bearer secret" } };

async function harness(installed: boolean, customModels?: string) {
  const directory = await mkdtemp(join(tmpdir(), "tau-agy-host-"));
  directories.push(directory);
  const geminiDir = join(directory, "gemini");
  await mkdir(join(geminiDir, "config", "skills"), { recursive: true });
  await writeFile(join(geminiDir, "settings.json"), JSON.stringify({ mcpServers: { pencil: { command: "/opt/pencil" } } }));
  const binary = join(directory, "bin", "agy");
  if (installed) {
    await mkdir(join(directory, "bin"), { recursive: true });
    await writeFile(binary, "#!/bin/sh\necho 1.5.29\n", { mode: 0o755 });
    await chmod(binary, 0o755);
  }
  const backends: HostRuntimeBackendProvider[] = [];
  const published: Array<{ name: string; payload: unknown }> = [];
  const loggedOut: string[] = [];
  const connected: RuntimeSessionInfo[] = [];
  const openSession = vi.fn(async (): Promise<AntigravitySessionLike> => ({
    closed: false, sessionId: undefined, modeId: "default", stderr: "",
    logout: async () => { loggedOut.push("out"); },
    newSession: async () => ({ sessionId: "acp-9" }),
    resumeSession: async (sessionId: string) => ({ sessionId }),
    modelOptions: () => [{ value: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)" }],
    modeOptions: () => [{ value: "default", name: "Default" }],
    currentModel: () => "gemini-3.8-flash-low",
    setModel: async () => undefined, setMode: async () => undefined,
    prompt: async () => ({ stopReason: "end_turn" }),
    cancel: async () => undefined, close: async () => undefined,
  }));
  const registry = await activateHostKit(createAntigravityHostExtension({ openSession, sessionsDir: join(directory, "sessions"), env: { TAU_ANTIGRAVITY_ACP_COMMAND: installed ? binary : "" }, platform: "darwin", arch: "arm64", geminiDir }), {
    stateDir: join(directory, "state"),
    settings: async () => ({ options: {}, values: { customModels: customModels ?? "" } }),
    findCommand: () => undefined,
    registerRuntimeBackend: (provider) => { backends.push(provider); return () => undefined; },
    mcp: { registerTools: () => () => undefined, gate: () => () => undefined, connect: async (thread) => { connected.push(thread); return TAU_SERVER; } },
  }, (event) => { if (event.type === "extension-event") published.push({ name: event.name, payload: event.payload }); });
  const signIn = async () => {
    const token = profileTokenPath(join(directory, "state", "tau.antigravity"));
    await mkdir(join(token, ".."), { recursive: true });
    await writeFile(token, "{}");
    return token;
  };
  return { registry, backends, openSession, published, directory, geminiDir, loggedOut, connected, signIn };
}

describe("Antigravity host half", () => {
  it("tells Onboarding why the user's own Antigravity conversations cannot be imported, and is silent without any", async () => {
    const { registry, geminiDir } = await harness(true);
    let call!: (command: string) => Promise<unknown>;
    await registry.activate({ id: "tau.onboarding", name: "Onboarding", activate(context) { call = (command) => context.invokeHostExtension("tau.antigravity", command); } } as HostExtension);
    await expect(call("import-scan")).resolves.toEqual({ source: "antigravity", sessions: [], truncated: false });
    await mkdir(join(geminiDir, "antigravity", "conversations"), { recursive: true });
    await expect(call("import-scan")).resolves.toEqual({ source: "antigravity", sessions: [], truncated: false, unsupported: expect.stringContaining("a Gemini home of its own") });
  });

  it("offers configured IDs in drafts and passes them to the session", async () => {
    const custom = "gateway/new-model";
    const { backends, directory, openSession } = await harness(true, custom);
    const token = profileTokenPath(join(directory, "state", "tau.antigravity"));
    await mkdir(join(token, ".."), { recursive: true });
    await writeFile(token, "{}");
    expect((await backends[0]!.newThreadCatalog!())?.models).toContainEqual({ provider: "google", id: custom, name: custom });
    const backend = await backends[0]!.open("custom-thread", directory, { resume: false }, { projectName: "repo", permissionLevel: () => "full", onMessage: () => undefined, onEvent: () => undefined } as never);
    try {
      expect((await backend.models()).some((model) => model.id === custom)).toBe(true);
      await backend.prompt({ text: "Hi", delivery: "prompt" });
      expect(openSession).toHaveBeenCalledWith(expect.objectContaining({ customModels: [custom] }));
    } finally { await backend.dispose(); }
  });

  it("takes a server path from the Providers card, checks it, and leaves an environment override alone", async () => {
    const pinned = await harness(true);
    await expect(pinned.registry.invoke("tau.antigravity", "set-command", { command: "/elsewhere" })).rejects.toThrow("TAU_ANTIGRAVITY_ACP_COMMAND is set");
    await expect(pinned.registry.invoke("tau.antigravity", "status")).resolves.toMatchObject({ commandSource: "env", source: "override" });

    const own = await harness(false);
    await expect(own.registry.invoke("tau.antigravity", "set-command", { command: join(own.directory, "missing", "agy") })).rejects.toThrow("missing or not executable");
    await mkdir(join(own.directory, "bin"), { recursive: true });
    const binary = join(own.directory, "bin", "agy");
    await writeFile(binary, "#!/bin/sh\necho 1.5.29\n", { mode: 0o755 });
    await expect(own.registry.invoke("tau.antigravity", "set-command", { command: binary })).resolves.toEqual({ command: binary });
    await expect(own.registry.invoke("tau.antigravity", "status")).resolves.toMatchObject({ installed: true, source: "override", command: binary, commandSource: "setting" });
  });

  it("offers an update only for the runtime Tau installed itself", async () => {
    const own = await harness(true);
    const version = await own.backends[0]!.version!();
    expect(version?.tool).toBe("Antigravity");
    // The override is the user's binary; Tau names no release for it.
    expect(version?.latest).toBeUndefined();
    await expect((await harness(false)).backends[0]!.version!()).resolves.toBeUndefined();
  });

  it("registers its backend with a label and Google as the model provider, and opens threads through the seam", async () => {
    const { backends, openSession, registry, signIn } = await harness(true);
    await signIn();
    const [provider] = backends;
    expect(provider).toMatchObject({ kind: "antigravity", label: "Antigravity", modelProvider: "google", homeProviders: ["google"], ownPlan: true });
    expect(provider?.adapter.capabilities).toEqual({ skillInvocationDialect: "antigravity", ownsModelSelection: false, interactiveApprovals: true, fileAttachments: true });
    const backend = await provider!.open("thread-1", "/repo", { resume: false }, { projectName: "repo", permissionLevel: () => "full", onMessage: () => undefined, onEvent: () => undefined, ask: async () => ({ cancelled: true }) });
    await backend.prompt({ text: "hi", delivery: "prompt" });
    expect(openSession).toHaveBeenCalledTimes(1);
    expect((openSession.mock.calls as unknown as Array<[unknown]>)[0]![0]).toMatchObject({ threadId: "thread-1", cwd: "/repo", executable: { source: "override" } });
    expect((await provider!.listThreads()).map((thread) => [thread.threadId, thread.model])).toEqual([["thread-1", { provider: "google", id: "gemini-3.8-flash-low" }]]);
    expect(await registry.invoke("tau.antigravity", "status")).toMatchObject({ installed: true, source: "override", signedIn: true });
  });

  it("allows reading a thread but never sends through an undeclared CLI login or an old live session", async () => {
    const { backends, openSession, connected, signIn } = await harness(true);
    const backend = await backends[0]!.open("saved", "/repo", { resume: true }, { projectName: "repo", permissionLevel: () => "full", onMessage: () => undefined, onEvent: () => undefined } as never);
    try {
      await expect(backend.prompt({ text: "blocked", delivery: "prompt" })).rejects.toThrow("Sign in to Antigravity");
      expect(openSession).not.toHaveBeenCalled();
      expect(connected).toEqual([]);
      const token = await signIn();
      await backend.prompt({ text: "allowed", delivery: "prompt" });
      await rm(token);
      await expect(backend.prompt({ text: "blocked again", delivery: "prompt" })).rejects.toThrow("Sign in to Antigravity");
      expect(openSession).toHaveBeenCalledTimes(1);
    } finally { await backend.dispose(); }
  });

  it("stops reusing a rejected Google login and revokes plan checks even if the CLI left a file", async () => {
    const { backends, registry, signIn, openSession } = await harness(true);
    const file = await signIn();
    await registry.invoke("tau.antigravity", "set-limits", { enabled: true });
    const session = await openSession();
    openSession.mockClear().mockResolvedValueOnce({
      ...session, newSession: async () => { throw new AcpRequestError("session/new", -32000, "Authentication required."); },
    });
    const backend = await backends[0]!.open("expired", "/repo", { resume: false }, { projectName: "repo", permissionLevel: () => "full", onMessage: () => undefined, onEvent: () => undefined } as never);
    try {
      await expect(backend.prompt({ text: "go", delivery: "prompt" })).rejects.toThrow("Sign in to Antigravity again");
      expect(existsSync(file)).toBe(true);
      await expect(registry.invoke("tau.antigravity", "status")).resolves.toMatchObject({ signedIn: false, limitsEnabled: false });
      await expect(backend.prompt({ text: "again", delivery: "prompt" })).rejects.toThrow("Sign in to Antigravity");
      expect(openSession).toHaveBeenCalledTimes(1);
    } finally { await backend.dispose(); }
  });

  it("starts a thread's session with the user's MCP servers and Tau's, and a sign-out with none of Tau's", async () => {
    const { backends, openSession, connected, registry, signIn } = await harness(true);
    await signIn();
    const backend = await backends[0]!.open("thread-1", "/repo", { resume: false }, { projectName: "repo", permissionLevel: () => "full", onMessage: () => undefined, onEvent: () => undefined, ask: async () => ({ cancelled: true }) });
    await backend.prompt({ text: "hi", delivery: "prompt" });
    expect(connected).toEqual([{ sessionId: "thread-1", cwd: "/repo", nativeCapabilities: ["background-work"] }]);
    expect((openSession.mock.calls as unknown as Array<[{ mcpServers: unknown }]>)[0]![0].mcpServers).toEqual([
      { name: "pencil", command: "/opt/pencil", args: [], env: [] },
      { type: "http", name: "tau", url: "http://127.0.0.1:4100/mcp", headers: [{ name: "Authorization", value: "Bearer secret" }] },
    ]);
    await registry.invoke("tau.antigravity", "logout");
    expect(connected).toHaveLength(1);
    expect((openSession.mock.calls as unknown as Array<[{ mcpServers: unknown }]>)[1]![0].mcpServers).toEqual([{ name: "pencil", command: "/opt/pencil", args: [], env: [] }]);
  });

  it("keeps the account's models for the next start, and reports the user's MCP servers and the release it can install", async () => {
    const { backends, registry, geminiDir, signIn } = await harness(true);
    await signIn();
    const thread = { projectName: "repo", permissionLevel: () => "full" as const, onMessage: () => undefined, onEvent: () => undefined, ask: async () => ({ cancelled: true as const }) };
    const backend = await backends[0]!.open("thread-1", "/repo", { resume: false }, thread);
    await backend.prompt({ text: "hi", delivery: "prompt" });
    await backend.dispose();

    // A second thread has no session of its own yet and still lists the models.
    const next = await backends[0]!.open("thread-2", "/repo", { resume: false }, thread);
    expect((await next.models()).map((model) => model.id)).toEqual(["gemini-3.8-flash-low"]);
    const status = await registry.invoke("tau.antigravity", "status") as { mcpServers: string[]; models: number; available: string };
    expect(status.mcpServers).toEqual(["pencil"]);
    expect(status.models).toBe(1);
    expect(status.available).toMatch(/^1\.5\./u);
    expect(existsSync(join(geminiDir, "config", "skills"))).toBe(true);
  });

  it("signs out through the agent, without opening a sign-in first", async () => {
    const { registry, openSession, loggedOut } = await harness(true);
    expect(await registry.invoke("tau.antigravity", "logout")).toEqual({ signedOut: true });
    expect(loggedOut).toEqual(["out"]);
    expect((openSession.mock.calls as unknown as Array<[{ authenticate?: boolean }]>)[0]![0].authenticate).toBe(false);
  });

  it("reports a missing runtime from status and refuses to open a thread without it", async () => {
    const { backends, registry } = await harness(false);
    expect(await registry.invoke("tau.antigravity", "status")).toMatchObject({ installed: false, message: expect.stringMatching(/not installed/u) });
    await expect(backends[0]!.open("t", "/repo", { resume: false }, { projectName: "repo", permissionLevel: () => "full", onMessage: () => undefined, onEvent: () => undefined, ask: async () => ({ cancelled: true }) })).rejects.toThrow(/not installed/u);
  });

  it("hands each thread's running total to the Usage kit and to no other kit", async () => {
    const { registry, directory } = await harness(true);
    const store = new AntigravitySessionStore({ filePath: AntigravitySessionStore.defaultPath(join(directory, "sessions")) });
    await store.recordUsage("thread-1", "/repo", { inputTokens: 5, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 6, costUsd: 0, turns: 2 });
    await store.setObservedModel("thread-1", "/repo", "gemini-3.8-flash-low");
    const reader = (id: string): HostExtension & { read?: () => Promise<unknown> } => {
      const extension: HostExtension & { read?: () => Promise<unknown> } = {
        id,
        name: id,
        activate(context) { extension.read = () => context.invokeHostExtension("tau.antigravity", "usage"); },
      };
      return extension;
    };
    const usageKit = reader("tau.usage");
    const stranger = reader("acme.stranger");
    await registry.activate(usageKit);
    await registry.activate(stranger);
    expect(await usageKit.read!()).toEqual({
      threads: [expect.objectContaining({ threadId: "thread-1", cwd: "/repo", model: "gemini-3.8-flash-low", usage: expect.objectContaining({ totalTokens: 6, turns: 2 }) })],
    });
    await expect(stranger.read!()).rejects.toThrow("Caller acme.stranger is not allowed to invoke tau.antigravity/usage.");
  });

  it.each([false, true])("with installed=%s, keeps a draft unavailable until installation and sign-in are ready", async (installed) => {
    const { backends, registry, directory, openSession } = await harness(installed);
    const provider = backends[0]!;
    const status = installed ? "sign-in-required" : "not-installed";
    await expect(provider.newThreadCatalog!()).resolves.toMatchObject({ status, models: [], thinkingLevels: {}, note: expect.any(String) });
    const store = new AntigravitySessionStore({ filePath: AntigravitySessionStore.defaultPath(join(directory, "sessions")) });
    await store.setModels([{ value: "stored-model", name: "Stored model" }]);
    await expect(provider.newThreadCatalog!()).resolves.toMatchObject({ status, models: [] });
    await expect(registry.invoke("tau.antigravity", "status")).resolves.toMatchObject(installed ? { installed: true, signedIn: false } : { installed: false });
    await expect(registry.invoke("tau.antigravity", "sign-in-state")).resolves.toMatchObject({ account: { signedIn: false } });
    expect(openSession).not.toHaveBeenCalled();
  });

  it("offers a signed-in draft the models its last session named, and hides them after sign-out", async () => {
    const { backends, directory } = await harness(true);
    const token = profileTokenPath(join(directory, "state", "tau.antigravity"));
    await mkdir(join(token, ".."), { recursive: true });
    await writeFile(token, "{}");
    await expect(backends[0]!.newThreadCatalog!()).resolves.toEqual({ models: [], thinkingLevels: {}, note: "Antigravity names its models once a thread has started; choose one then." });
    const onCatalogChanged = vi.fn();
    const backend = await backends[0]!.open("agy-thread", directory, { resume: false }, { projectName: "repo", onCatalogChanged, permissionLevel: () => "full", onMessage: () => undefined, onEvent: () => undefined, ask: async () => ({ cancelled: true }) } as never);
    await backend.prompt({ text: "Reply with one word.", delivery: "prompt" }).catch(() => undefined);
    await vi.waitFor(() => expect(onCatalogChanged).toHaveBeenCalledTimes(1));
    await backend.dispose();
    await expect(backends[0]!.newThreadCatalog!()).resolves.toEqual({ models: [{ provider: "google", id: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)" }], thinkingLevels: {} });
    await rm(token);
    await expect(backends[0]!.newThreadCatalog!()).resolves.toMatchObject({ status: "sign-in-required", models: [] });
  });

  it("lists what each thread cost from its store, without opening it", async () => {
    const { backends, directory } = await harness(true);
    const store = new AntigravitySessionStore({ filePath: AntigravitySessionStore.defaultPath(join(directory, "sessions")) });
    const total = (turns: number) => ({ inputTokens: 1_000 * turns, outputTokens: 100 * turns, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 1_100 * turns, costUsd: 0.25 * turns, turns });
    await store.recordUsage("turns", "/repo", total(1), { provider: "google", model: "gemini-3.8-flash-low", billing: "subscription", ...total(1), at: 1 });
    await store.recordUsage("turns", "/repo", total(2), { provider: "anthropic", model: "claude-sonnet-4-6", billing: "subscription", ...total(1), at: 2 });
    await store.recordUsage("legacy", "/repo", total(1));
    await store.setModel("legacy", "/repo", "claude-sonnet-4-6");
    await store.ensure("unused", "/repo");
    const listed = new Map((await backends[0]!.listThreads()).map((record) => [record.threadId, record.usage]));
    expect(listed.get("turns")).toEqual([
      { provider: "google", model: "gemini-3.8-flash-low", billing: "subscription", ...total(1) },
      { provider: "anthropic", model: "claude-sonnet-4-6", billing: "subscription", ...total(1) },
    ]);
    expect(listed.get("legacy")).toEqual([{ provider: "anthropic", model: "claude-sonnet-4-6", ...total(1) }]);
    expect(listed.get("unused")).toBeUndefined();
  });
});
