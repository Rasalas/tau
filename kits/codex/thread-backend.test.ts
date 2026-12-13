import { backendPrompts } from "../../src/main/test-support/backend-prompts.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { TurnActivityStore, type BackendPrompt, type HostExecutionPolicy, type ExtensionUiAnswer, type RuntimePermissionLevel, type ThreadRuntimeEvent, type UiMessage, type UiToolRun } from "tau/host-extension";
import { CodexAppServer } from "./app-server.js";
import { ALLOW, ALLOW_SESSION } from "./approvals.js";
import { spawnRpcProcess } from "./rpc.js";
import { createCodexRuntimeAdapter } from "./runtime-adapter.js";
import { CodexSessionStore } from "./session-store.js";
import { mergeCodexSnapshot, type CodexRateSnapshot } from "./limits.js";
import { CodexThreadRuntimeBackend, storedModel, userInput, type CodexSessionLike, type CodexThreadBackendOptions } from "./thread-backend.js";
import frames from "./fixtures/app-server-frames.json" with { type: "json" };

/**
 * The backend against `fixtures/stub-app-server.mjs`, a real child process
 * that replays turns recorded from codex-cli 0.154.0.
 */
const STUB = fileURLToPath(new URL("./fixtures/stub-app-server.mjs", import.meta.url));
const directories: string[] = [];
const backends: CodexThreadRuntimeBackend[] = [];

it("adopts a Codex title, persists it, and preserves a manual rename against later native events", async () => {
  const space = await scratch();
  const { backend, events } = await open(space);
  await backend.prompt({ text: "[scenario:title]", delivery: "prompt" });
  expect(backend.state()).toMatchObject({ title: "Bildvorschau im Chat", titleSource: "generated" });
  expect(await space.store.get("tau-1")).toMatchObject({ title: "Bildvorschau im Chat" });
  expect(events.some((event) => event.type === "title")).toBe(true);
  await backend.setTitle("Mein Titel", "renamed");
  await backend.prompt({ text: "[scenario:title]", delivery: "prompt" });
  expect(backend.state()).toMatchObject({ title: "Mein Titel", titleSource: "renamed" });
  expect(await space.store.get("tau-1")).toMatchObject({ title: "Mein Titel", titleSource: "renamed" });
});

it("publishes only changed quota windows and starts a fresh snapshot after restarting Codex", async () => {
  const space = await scratch();
  const updates: unknown[] = [];
  let accountRead: CodexRateSnapshot | undefined;
  const { backend } = await open(space, { onRateLimits: (update) => {
    updates.push(update);
    accountRead = mergeCodexSnapshot(accountRead, update);
    // A fresh probe saw a reset after this session cached its first snapshot.
    if (updates.length === 1) accountRead = { ...accountRead, primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: 1_790_001_000 } };
  } });
  await backend.prompt({ text: "[scenario:ratelimits]", delivery: "prompt" });
  expect(updates).toHaveLength(2);
  expect(updates[1]).toEqual({ secondary: { usedPercent: 21, windowDurationMins: 10_080, resetsAt: 1_790_400_000 } });
  expect(accountRead?.primary?.usedPercent).toBe(5);
  expect(accountRead?.secondary?.usedPercent).toBe(21);
  await backend.capabilities.restart!.restart();
  await backend.prompt({ text: "[scenario:ratelimits]", delivery: "prompt" });
  expect(updates).toHaveLength(4);
  expect(updates[2]).toMatchObject({ primary: { usedPercent: 100 }, secondary: { usedPercent: 20 } });
});

it("completes through a disposable Codex session without adding a turn to the original thread", async () => {
  const space = await scratch();
  const { backend } = await open(space);
  await backend.capabilities.completions!.models!();
  await expect(backend.capabilities.completions!.complete("openai", "gpt-5.6-luna", { system: "Write a title", prompt: "Name the task" })).resolves.toBe("hello");
  expect(await backend.transcript()).toEqual([]);
  const requests = await sent(space);
  expect(requests.find((entry) => entry.method === "thread/start")?.params).toMatchObject({ ephemeral: true, sandbox: "read-only", baseInstructions: "Write a title" });
  expect(requests.find((entry) => entry.method === "turn/start")?.params).toMatchObject({ model: "gpt-5.6-luna", effort: "low", sandboxPolicy: { type: "readOnly", networkAccess: false } });
});

describe("a command Codex keeps running after its turn", () => {
  it("shows as background work, ends the turn's card as running on, and wakes the thread when it ends", async () => {
    const space = await scratch();
    const ended: Array<{ label: string; exitCode?: number; output?: string }> = [];
    const { backend, events } = await open(space, { onBackgroundEnded: (command) => ended.push(command) });
    await backend.prompt({ text: "[scenario:background]", delivery: "prompt" });
    expect(events).toContainEqual(expect.objectContaining({ type: "tool-end", tool: expect.objectContaining({ status: "done", output: "watching\nKeeps running in the background." }) }));
    await until(() => ended.length === 1);
    expect(ended).toEqual([{ label: "gh run watch 42", exitCode: 0, output: "watching\nrun 42 succeeded" }]);
    expect(backend.capabilities.background!.current()).toEqual([expect.objectContaining({ id: "bg-item", state: "reported" })]);
    expect(events.filter((event) => event.type === "background")).toHaveLength(2);
    await backend.prompt({ text: "Handle the result", delivery: "prompt" });
    expect(backend.capabilities.background!.current()).toEqual([]);
  });

  it("stops through Codex's background terminals without waking the thread", async () => {
    const space = await scratch();
    const ended: unknown[] = [];
    const { backend } = await open(space, { onBackgroundEnded: (command) => ended.push(command) });
    await backend.prompt({ text: "[scenario:backgroundstop]", delivery: "prompt" });
    // This scenario holds the command until stop; a timed exit may precede prompt's return.
    expect(backend.capabilities.background!.current()).toEqual([expect.objectContaining({ id: "bg-item", kind: "command", label: "gh run watch 42" })]);
    await expect(backend.capabilities.background!.stop("other")).rejects.toThrow("no longer running");
    await backend.capabilities.background!.stop("bg-item");
    expect(backend.capabilities.background!.current()).toEqual([]);
    expect((await sent(space)).find((entry) => entry.method === "thread/backgroundTerminals/terminate")?.params).toMatchObject({ processId: "pty-1" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ended).toEqual([]);
  });
});

describe("MCP Apps", () => {
  it("declares the extension when the session starts", async () => {
    const space = await scratch();
    const { backend } = await open(space);
    await backend.prompt({ text: "hi", delivery: "prompt" });
    const initialize = (await sent(space)).find((entry) => entry.method === "initialize");
    expect(initialize?.params).toMatchObject({ capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } } });
  });

  it("marks the tool card and hands the finished call to its owner with a reader on the live session", async () => {
    const space = await scratch();
    const captures: Array<Parameters<NonNullable<CodexThreadBackendOptions["onMcpApp"]>>> = [];
    const { backend, events } = await open(space, { onMcpApp: (capture, reader) => { captures.push([capture, reader]); } });
    await backend.prompt({ text: "[scenario:mcpapp]", delivery: "prompt" });
    const ref = { "tau.codex.mcp-app": { server: "fixture", tool: "counter", resourceUri: "ui://fixture/counter.html" } };
    expect(events.filter((event) => event.type === "tool-start" || event.type === "tool-end")).toEqual([
      expect.objectContaining({ tool: expect.objectContaining({ extras: ref }) }),
      expect.objectContaining({ tool: expect.objectContaining({ extras: ref, status: "done" }) }),
    ]);
    expect(captures).toHaveLength(1);
    const [capture, reader] = captures[0]!;
    expect(capture).toMatchObject({ itemId: "mcp-item", server: "fixture", tool: "counter", arguments: { start: 1 }, result: { content: [{ type: "text", text: "1" }], structuredContent: { count: 1 } } });
    const read = await reader.read({ threadId: reader.codexThreadId, originCallId: "mcp-item", server: "fixture", uri: "ui://fixture/counter.html" });
    expect(read.contents[0]).toMatchObject({ uri: "ui://fixture/counter.html", mimeType: "text/html;profile=mcp-app" });
    expect((await sent(space)).find((entry) => entry.method === "mcpServer/resource/read")?.params).toMatchObject({ threadId: reader.codexThreadId, originCallId: "mcp-item", server: "fixture" });
  });

  it("sends the apps' changed context as an extra input item, once, and keeps it out of the transcript", async () => {
    const space = await scratch();
    const committed: string[] = [];
    let pending: string | undefined = "<untrusted_app_context>x</untrusted_app_context>";
    const { backend } = await open(space, {
      appContext: async () => pending ? { text: pending, commit: async () => { committed.push(pending!); pending = undefined; } } : undefined,
    });
    await backend.prompt({ text: "first", delivery: "prompt" });
    await backend.prompt({ text: "second", delivery: "prompt" });
    const turns = (await sent(space)).filter((entry) => entry.method === "turn/start").map((entry) => entry.params!.input);
    expect(turns[0]).toEqual([{ type: "text", text: "first", text_elements: [] }, { type: "text", text: "<untrusted_app_context>x</untrusted_app_context>", text_elements: [] }]);
    expect(turns[1]).toEqual([{ type: "text", text: "second", text_elements: [] }]);
    expect(committed).toHaveLength(1);
    expect((await backend.transcript()).filter((message) => message.role === "user").map((message) => message.text)).toEqual(["first", "second"]);
  });
});

async function until(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.dispose()));
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), "tau-codex-backend-"));
  directories.push(dir);
  return { dir, log: join(dir, "stub.log"), threads: join(dir, "threads.json"), store: new CodexSessionStore({ filePath: join(dir, "codex-runtime-sessions.json") }) };
}

type Scratch = Awaited<ReturnType<typeof scratch>>;

async function open(space: Scratch, options: { onRateLimits?: CodexThreadBackendOptions["onRateLimits"]; onBackgroundEnded?: CodexThreadBackendOptions["onBackgroundEnded"]; level?: RuntimePermissionLevel; answer?: (prompt: BackendPrompt) => Promise<ExtensionUiAnswer> | ExtensionUiAnswer; resume?: boolean; script?: string[]; tools?: string[]; activity?: TurnActivityStore; policy?: () => Promise<HostExecutionPolicy>; platform?: NodeJS.Platform; sessionCurrent?: (session: CodexSessionLike) => Promise<boolean>; onMcpApp?: CodexThreadBackendOptions["onMcpApp"]; appContext?: CodexThreadBackendOptions["appContext"]; cancelPrompts?: () => void } = {}) {
  const events: ThreadRuntimeEvent[] = [];
  const asked: BackendPrompt[] = [];
  const processes: ReturnType<typeof spawnRpcProcess>[] = [];
  const backend = new CodexThreadRuntimeBackend("tau-1", space.dir, {
    adapter: createCodexRuntimeAdapter(),
    store: space.store,
    openSession: (input) => CodexAppServer.open({
      command: process.execPath,
      cwd: input.cwd,
      env: { ...process.env, STUB_LOG: space.log, STUB_THREADS: space.threads, CODEX_HOME: join(space.dir, "home") },
      clientVersion: "test",
      spawn: (spawn) => { const child = spawnRpcProcess({ ...spawn, args: options.script ?? [STUB, ...spawn.args] }); processes.push(child); return child; },
      onNotification: input.onNotification,
      onRequest: input.onRequest,
      onExit: input.onExit,
    }),
    ...(options.sessionCurrent ? { sessionCurrent: options.sessionCurrent } : {}),
    models: async () => frames.models.map(storedModel),
    onEvent: (event) => events.push(event),
    cancelPrompts: options.cancelPrompts,
    onRateLimits: options.onRateLimits,
    ask: async (prompt) => { asked.push(prompt); return options.answer ? options.answer(prompt) : { cancelled: true }; },
    permissionLevel: () => options.level ?? "full",
    ...(options.tools ? { tools: options.tools } : {}),
    ...(options.activity ? { activity: options.activity } : {}),
    ...(options.policy ? { executionPolicy: options.policy } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.onBackgroundEnded ? { onBackgroundEnded: options.onBackgroundEnded } : {}),
    ...(options.onMcpApp ? { onMcpApp: options.onMcpApp } : {}),
    ...(options.appContext ? { appContext: options.appContext } : {}),
  });
  backends.push(backend);
  await backend.start(options.resume ? "resume" : "create");
  return { backend, events, asked, processes };
}

async function sent(space: Scratch): Promise<Array<{ method?: string; params?: Record<string, unknown>; answered?: string; result?: unknown }>> {
  return (await readFile(space.log, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
}

describe("CodexThreadRuntimeBackend before its first turn", () => {
  const unopened = async (configured?: { model?: string; effort?: string }) => {
    const space = await scratch();
    const backend = new CodexThreadRuntimeBackend("tau-1", space.dir, {
      adapter: createCodexRuntimeAdapter("codex@work"),
      store: space.store,
      instance: "work",
      openSession: async () => { throw new Error("no session before the first turn"); },
      storedModels: async () => frames.models.map(storedModel),
      ...(configured ? { configuredModel: async () => configured } : {}),
    });
    backends.push(backend);
    await backend.start("create");
    return { backend, space };
  };

  it("shows the model and effort the home's config.toml sets, not the account's default", async () => {
    const { backend } = await unopened({ model: "gpt-5.6-luna", effort: "low" });
    expect(backend.catalogView()).toMatchObject({ model: { provider: "openai", id: "gpt-5.6-luna" }, thinkingLevel: "default (low)" });
    expect(backend.catalogView().thinkingLevels).toEqual(["default (low)", "low", "medium", "high", "xhigh", "max"]);
  });

  it("falls back to the account's default model without a config.toml", async () => {
    const { backend } = await unopened();
    expect(backend.catalogView()).toMatchObject({ model: { id: "gpt-6-astra" }, thinkingLevel: "default (medium)" });
  });

  it("carries its instance's kind and keeps its record on that instance", async () => {
    const { backend, space } = await unopened();
    expect(backend.kind).toBe("codex@work");
    await expect(space.store.get("tau-1")).resolves.toMatchObject({ instance: "work" });
    await expect(space.store.list("default")).resolves.toEqual([]);
  });
});

describe("CodexThreadRuntimeBackend against the app-server stub", () => {
  it("starts a Codex thread, streams the answer and keeps both messages and the usage", async () => {
    const space = await scratch();
    const { backend, events } = await open(space);
    const result = await backend.prompt({ text: "Reply with exactly one word: hello.", delivery: "prompt", identity: { clientMessageId: "m1", clientTurnId: "t1" } });
    expect(result).toEqual({ assistantText: "hello" });
    const types = events.map((event) => event.type);
    expect(types[0]).toBe("user-message");
    expect(types).toContain("assistant-delta");
    expect(types.at(-2)).toBe("turn-settled");
    expect(events.find((event) => event.type === "turn-settled")).toEqual({ type: "turn-settled", status: "completed" });
    expect((await backend.transcript()).map((message) => [message.role, message.text])).toEqual([["user", "Reply with exactly one word: hello."], ["assistant", "hello"]]);
    const view = backend.catalogView();
    expect(view.model).toEqual({ provider: "openai", id: "gpt-5.6-luna", name: "GPT-5.6-Luna" });
    // The effort Codex reported for the thread (the user's config) names the default.
    expect(view.thinkingLevels).toEqual(["default (low)", "low", "medium", "high", "xhigh", "max"]);
    expect(view.usage).toMatchObject({ turns: 1, costUsd: 0 });
    expect(view.usage!.totalTokens).toBeGreaterThan(0);
    const stored = await space.store.get("tau-1");
    expect(stored?.codexThreadId).toMatch(/^thread-/u);
    expect(stored?.usage?.turns).toBe(1);
    // Each turn is kept on its own, dated, with the model and the login's billing.
    expect(stored?.usageTurns).toEqual([expect.objectContaining({ provider: "openai", model: "gpt-5.6-luna", billing: "subscription", turns: 1, costUsd: 0, totalTokens: view.usage!.totalTokens })]);
    expect(stored?.usageTurns?.[0]?.at).toEqual(expect.any(Number));
    // Tau's access level travels with every turn; full access runs without a sandbox.
    const turn = (await sent(space)).find((message) => message.method === "turn/start");
    expect(turn?.params).toMatchObject({ approvalPolicy: "never", approvalsReviewer: "user", sandboxPolicy: { type: "dangerFullAccess" } });
  });

  it("lets Codex's own reviewer answer at auto level, inside the workspace sandbox", async () => {
    const space = await scratch();
    const { backend } = await open(space, { level: "auto" });
    await backend.prompt({ text: "Reply with exactly one word: hello.", delivery: "prompt" });
    const log = await sent(space);
    expect(log.find((message) => message.method === "thread/start")?.params).toMatchObject({ approvalPolicy: "on-request", approvalsReviewer: "auto_review", sandbox: "workspace-write" });
    expect(log.find((message) => message.method === "turn/start")?.params).toMatchObject({ approvalPolicy: "on-request", approvalsReviewer: "auto_review", sandboxPolicy: { type: "workspaceWrite" } });
  });

  it("asks before a command at ask level, answers Codex with the choice and shows the command as a card", async () => {
    const space = await scratch();
    const { backend, events, asked } = await open(space, { level: "ask", answer: () => ({ value: ALLOW }) });
    await backend.prompt({ text: "Run it [scenario:command]", delivery: "prompt" });
    expect(asked).toEqual([expect.objectContaining({ kind: "select", title: "Codex wants to run a command", message: expect.stringContaining("echo tau-ok > out.txt && cat out.txt") })]);
    const log = await sent(space);
    expect(log.find((message) => message.answered === "item/commandExecution/requestApproval")?.result).toEqual({ decision: "accept" });
    expect(log.find((message) => message.method === "thread/start")?.params).toMatchObject({ approvalPolicy: "untrusted", sandbox: "workspace-write" });
    expect(events.find((event) => event.type === "tool-end")).toMatchObject({ tool: { name: "bash", status: "done", output: "tau-ok\n" } });
  });

  it("asks an MCP server's form field by field, paged together, and sends Codex the values", async () => {
    const space = await scratch();
    const answers: ExtensionUiAnswer[] = [{ value: "Production" }, { value: "after lunch", typed: true }];
    const { backend, asked, events } = await open(space, { answer: () => answers.shift() ?? { cancelled: true } });
    await backend.prompt({ text: "Ship it [scenario:elicitation]", delivery: "prompt" });
    expect(asked.map((prompt) => [prompt.kind, prompt.title])).toEqual([["select", "Environment"], ["input", "Note (optional)"]]);
    expect(asked[0]!.message).toBe("Where should it go?");
    expect(asked[1]!.extras?.["tau.questionnaire"]).toMatchObject({ index: 1, questions: [{ header: "deploy", question: "Environment" }, { question: "Note (optional)" }] });
    expect((await sent(space)).find((message) => message.answered === "mcpServer/elicitation/request")?.result).toEqual({ action: "accept", content: { env: "prd", note: "after lunch" }, _meta: null });
    expect(events.find((event) => event.type === "tool-end")).toMatchObject({ tool: { name: "mcp__deploy__release", status: "done", output: "released" } });
  });

  it.each([
    [{ value: ALLOW }, "accept"],
    [{ value: "Deny" }, "decline"],
    [{ cancelled: true }, "decline"],
  ] as const)("negotiates OpenAI forms and returns %j as %s for Computer Use", async (answer, action) => {
    const space = await scratch();
    const { backend, asked } = await open(space, { answer: () => answer });
    await backend.prompt({ text: "Inspect the test window [scenario:computeruse]", delivery: "prompt" });
    expect(asked).toEqual([expect.objectContaining({ message: "Allow access to Tau Control Test?", options: [ALLOW, "Deny"] })]);
    expect((await sent(space)).find((message) => message.answered === "mcpServer/elicitation/request")?.result).toEqual({ action, content: {}, _meta: null });
  });

  it("declines an MCP server's form when a required field is skipped", async () => {
    const space = await scratch();
    const { backend } = await open(space, { answer: () => ({ cancelled: true }) });
    await backend.prompt({ text: "Ship it [scenario:elicitation]", delivery: "prompt" });
    expect((await sent(space)).find((message) => message.answered === "mcpServer/elicitation/request")?.result).toEqual({ action: "decline", content: null, _meta: null });
  });

  it("shows a permission request as a card that names what it grants, and grants it for the session", async () => {
    const space = await scratch();
    const { backend, asked } = await open(space, { answer: () => ({ value: ALLOW_SESSION }) });
    await backend.prompt({ text: "Fetch [scenario:permissions]", delivery: "prompt" });
    expect(asked).toEqual([expect.objectContaining({ kind: "select", title: "Codex asks for more permissions", message: `Fetch the release notes\nNetwork access\nWrite: ${space.dir}/notes` })]);
    expect((await sent(space)).find((message) => message.answered === "item/permissions/requestApproval")?.result).toEqual({
      permissions: { network: { enabled: true }, fileSystem: { read: null, write: [`${space.dir}/notes`] } },
      scope: "session",
    });
  });

  it("names the file an edit would write and passes an allowance for the session", async () => {
    const space = await scratch();
    const { backend, asked } = await open(space, { level: "ask", answer: () => ({ value: ALLOW_SESSION }) });
    await backend.prompt({ text: "Write it [scenario:edit]", delivery: "prompt" });
    expect(asked[0]?.title).toBe(`Codex wants to edit ${space.dir}/note.txt`);
    expect((await sent(space)).find((message) => message.answered === "item/fileChange/requestApproval")?.result).toEqual({ decision: "acceptForSession" });
  });

  it("answers later commands of the thread without asking after one was allowed for the session", async () => {
    const space = await scratch();
    const { backend, asked } = await open(space, { level: "ask", answer: () => ({ value: ALLOW_SESSION }) });
    await backend.prompt({ text: "Run it [scenario:command]", delivery: "prompt" });
    await backend.prompt({ text: "Run it again [scenario:command]", delivery: "prompt" });
    expect(asked).toHaveLength(1);
    const answers = (await sent(space)).filter((message) => message.answered === "item/commandExecution/requestApproval");
    expect(answers.map((message) => message.result)).toEqual([{ decision: "acceptForSession" }, { decision: "acceptForSession" }]);
  });

  it("keeps a plain Allow to the one command and a command allowance off file changes", async () => {
    const space = await scratch();
    const choices = [ALLOW, ALLOW_SESSION, ALLOW];
    const { backend, asked } = await open(space, { level: "ask", answer: () => ({ value: choices.shift() ?? ALLOW }) });
    await backend.prompt({ text: "Run it [scenario:command]", delivery: "prompt" });
    await backend.prompt({ text: "Run it [scenario:command]", delivery: "prompt" });
    await backend.prompt({ text: "Write it [scenario:edit]", delivery: "prompt" });
    expect(asked.map((prompt) => prompt.title)).toEqual(["Codex wants to run a command", "Codex wants to run a command", expect.stringContaining("Codex wants to edit")]);
  });

  it("asks again after the access level changed", async () => {
    const space = await scratch();
    const options: { level: RuntimePermissionLevel; answer: () => ExtensionUiAnswer } = { level: "ask", answer: () => ({ value: ALLOW_SESSION }) };
    const { backend, asked } = await open(space, options);
    await backend.prompt({ text: "Run it [scenario:command]", delivery: "prompt" });
    options.level = "auto";
    await backend.prompt({ text: "Run it [scenario:command]", delivery: "prompt" });
    expect(asked).toHaveLength(2);
  });

  it("interrupts the running turn on abort and closes its open tool", async () => {
    const space = await scratch();
    let approved!: () => void;
    const approval = new Promise<void>((resolve) => { approved = resolve; });
    const { backend, events } = await open(space, { level: "ask", answer: () => { approved(); return { value: ALLOW }; } });
    const run = backend.prompt({ text: "Run it [scenario:interrupt]", delivery: "prompt" });
    await approval;
    expect(backend.state().streaming).toBe(true);
    await backend.abort();
    await run;
    expect(events.find((event) => event.type === "turn-settled")).toEqual({ type: "turn-settled", status: "interrupted" });
    expect(events.find((event) => event.type === "tool-end")).toMatchObject({ tool: { name: "bash", status: "error", output: "Interrupted." } });
    expect((await sent(space)).some((message) => message.method === "turn/interrupt")).toBe(true);
    expect(backend.state().streaming).toBe(false);
  });

  it("settles the turn with the reason when Codex dies in the middle of it", async () => {
    const space = await scratch();
    const { backend, events } = await open(space);
    await backend.prompt({ text: "Go [scenario:crash]", delivery: "prompt" });
    expect(events.find((event) => event.type === "turn-settled")).toEqual({ type: "turn-settled", status: "error", error: "Codex exited with code 3.\nstub: gone" });
    expect(events).toContainEqual({ type: "notice", message: "Codex exited with code 3.\nstub: gone", level: "error" });
    // The next prompt spawns a new app-server and resumes the same Codex thread.
    await backend.prompt({ text: "Again.", delivery: "prompt" });
    expect(events.filter((event) => event.type === "turn-settled").at(-1)).toEqual({ type: "turn-settled", status: "completed" });
  });

  it("fails the turn with the reason when Codex dies before its handshake", async () => {
    const space = await scratch();
    const { backend, events } = await open(space, { script: ["-e", "process.stderr.write('stub: no login\\n'); process.exit(4)"] });
    await expect(backend.prompt({ text: "Hello.", delivery: "prompt" })).rejects.toThrow("Codex exited with code 4.\nstub: no login");
    expect(events.find((event) => event.type === "turn-settled")).toEqual({ type: "turn-settled", status: "error", error: "Codex exited with code 4.\nstub: no login" });
    expect(events.filter((event) => event.type === "notice")).toEqual([
      { type: "notice", message: "Codex reported an error: Codex exited with code 4.\nstub: no login", level: "error" },
    ]);
    expect(backend.state().streaming).toBe(false);
  });

  it("restarts only this live process, strictly resumes its session and retains the transcript", async () => {
    const space = await scratch();
    await space.store.setSelection("tau-1", space.dir, { serviceTier: "fast" });
    const { backend } = await open(space);
    await backend.prompt({ text: "Reply with exactly one word: hello.", delivery: "prompt" });
    const id = backend.providerSessionId;
    const transcript = await backend.transcript();
    await backend.capabilities.restart!.restart();
    expect(backend.providerSessionId).toBe(id);
    expect(await backend.transcript()).toEqual(transcript);
    const requests = await sent(space);
    expect(requests.filter((entry) => entry.method === "initialize")).toHaveLength(2);
    expect(requests.filter((entry) => entry.method === "thread/resume").map((entry) => entry.params?.threadId)).toEqual([id]);
    expect(requests.filter((entry) => entry.method === "thread/start")).toHaveLength(1);
    expect(requests.find((entry) => entry.method === "thread/resume")?.params?.serviceTier).toBe("fast");
    await backend.prompt({ text: "Again.", delivery: "prompt" });
    expect(backend.catalogView().usage?.turns).toBe(2);
  });

  it("resumes the same Codex thread in a new process after a restart", async () => {
    const space = await scratch();
    const first = await open(space);
    await first.backend.prompt({ text: "Reply with exactly one word: hello.", delivery: "prompt" });
    await first.backend.dispose();
    const codexThreadId = (await space.store.get("tau-1"))?.codexThreadId;

    const second = await open(space, { resume: true });
    expect((await second.backend.transcript()).map((message) => message.text)).toEqual(["Reply with exactly one word: hello.", "hello"]);
    await second.backend.prompt({ text: "Again.", delivery: "prompt" });
    const resumes = (await sent(space)).filter((message) => message.method === "thread/resume");
    expect(resumes.map((message) => message.params?.threadId)).toEqual([codexThreadId]);
    expect(second.events.some((event) => event.type === "notice")).toBe(false);
    expect(second.backend.catalogView().usage?.turns).toBe(2);
    expect((await space.store.get("tau-1"))?.usageTurns).toHaveLength(2);
  });

  it("keeps a turn's tool cards for the next open, anchored to a message the transcript shows again", async () => {
    const space = await scratch();
    const activity = new TurnActivityStore({ directory: join(space.dir, "activity") });
    const first = await open(space, { activity });
    const history = first.backend.capabilities.activityHistory!;
    expect(await history.load()).toEqual([]);
    await first.backend.prompt({ text: "Run it [scenario:command]", delivery: "prompt", identity: { clientMessageId: "c1", clientTurnId: "t1" } });
    // What the host records: the turn's tools, after the last message shown before the first of them.
    const shown: UiMessage[] = [];
    let anchor: string | undefined;
    const tools: UiToolRun[] = [];
    for (const event of first.events) {
      if (event.type === "user-message" || event.type === "assistant-end") shown.push(event.message);
      if (event.type === "tool-start") anchor ??= shown.at(-1)?.id;
      if (event.type === "tool-end") tools.push(event.tool);
    }
    expect(anchor).toBeDefined();
    await history.save({ id: "activity-tau-1-1", anchorMessageId: anchor!, status: "completed", tools });
    await first.backend.dispose();

    const second = await open(space, { resume: true, activity });
    const [entry] = await second.backend.capabilities.activityHistory!.load();
    expect(entry).toMatchObject({ status: "completed", anchorMessageId: anchor, tools: [{ name: "bash", status: "done", output: "tau-ok\n" }] });
    expect((await second.backend.transcript()).map((message) => message.id)).toEqual(shown.map((message) => message.id));
  });

  it("starts a new Codex thread when the old one is gone, and says so", async () => {
    const space = await scratch();
    await space.store.ensure("tau-1", space.dir);
    await space.store.setCodexThread("tau-1", space.dir, "thread-vanished");
    const { backend, events } = await open(space, { resume: true });
    await backend.prompt({ text: "Hello.", delivery: "prompt" });
    expect(events).toContainEqual({ type: "notice", message: "Codex no longer has this conversation; a new one starts here.", level: "warning" });
    expect((await space.store.get("tau-1"))?.codexThreadId).not.toBe("thread-vanished");
  });

  it("sends the chosen model and effort with a turn, and runs read-only in Codex's read-only sandbox", async () => {
    const space = await scratch();
    const { backend } = await open(space, { level: "read-only" });
    await backend.models();
    await backend.capabilities.catalogWrite!.setModel("openai", "gpt-5.5");
    await backend.capabilities.catalogWrite!.setThinkingLevel("low");
    await expect(backend.capabilities.catalogWrite!.setThinkingLevel("ultra")).rejects.toThrow("no reasoning effort");
    await backend.prompt({ text: "Hello.", delivery: "prompt" });
    const turn = (await sent(space)).find((message) => message.method === "turn/start");
    expect(turn?.params).toMatchObject({ model: "gpt-5.5", effort: "low", approvalPolicy: "never", sandboxPolicy: { type: "readOnly" } });
    expect(await space.store.get("tau-1")).toMatchObject({ model: "gpt-5.5", effort: "low" });
  });
});

describe("plan mode", () => {
  it("runs a turn in Codex's plan collaboration mode, keeps the mode, and leaves it explicitly", async () => {
    const space = await scratch();
    const { backend } = await open(space);
    const mode = backend.capabilities.mode!;
    expect(mode.modes()).toEqual(["plan"]);
    expect(mode.current()).toBe("default");
    await backend.models();
    await backend.capabilities.catalogWrite!.setModel("openai", "gpt-5.5");
    await mode.set("plan");
    await expect(mode.set("review")).rejects.toThrow('no "review" mode');
    await backend.prompt({ text: "Hello.", delivery: "prompt" });
    const starts = async () => (await sent(space)).filter((message) => message.method === "turn/start");
    expect((await starts())[0]?.params?.collaborationMode).toEqual({ mode: "plan", settings: { model: "gpt-5.5", reasoning_effort: null, developer_instructions: null } });
    expect(await space.store.get("tau-1")).toMatchObject({ mode: "plan" });
    await mode.set("default");
    await backend.prompt({ text: "Hello.", delivery: "prompt" });
    expect((await starts())[1]?.params?.collaborationMode).toMatchObject({ mode: "default" });
    expect((await space.store.get("tau-1"))?.mode).toBeUndefined();
  });
});

describe("a Codex thread restricted to some tools", () => {
  it.each([["read", "grep"], ["read", "grep", "find", "ls", "read_pull_request_diff", "submit_pull_request_guide"]])("runs restricted tools %j read-only, including after resume", async (...tools) => {
    const space = await scratch();
    const { backend } = await open(space, { tools });
    await backend.prompt({ text: "Hello.", delivery: "prompt" });
    await backend.dispose();
    const resumed = await open(space, { resume: true });
    await resumed.backend.prompt({ text: "Again.", delivery: "prompt" });
    const turns = (await sent(space)).filter((message) => message.method === "turn/start");
    expect(turns.map((turn) => turn.params?.sandboxPolicy)).toEqual([{ type: "readOnly" }, { type: "readOnly" }]);
    expect((await space.store.get("tau-1"))?.tools).toEqual(tools);
  });

  it("keeps the workbench's level when the list names a tool that writes", async () => {
    const space = await scratch();
    const { backend } = await open(space, { tools: ["read", "edit"] });
    await backend.prompt({ text: "Hello.", delivery: "prompt" });
    const turn = (await sent(space)).find((message) => message.method === "turn/start");
    expect(turn?.params).toMatchObject({ sandboxPolicy: { type: "dangerFullAccess" } });
  });
});

describe("a Codex thread in a project that limits its network", () => {
  const limited: HostExecutionPolicy = { network: "loopback", allowHosts: ["pypi.org"], reasons: ["This project deploys to a server."], sources: ["tau.servers"] };

  it("runs every level in Codex's sandbox without network, and full access again once the limit is lifted", async () => {
    const space = await scratch();
    let policy = limited;
    const { backend } = await open(space, { policy: async () => policy });
    await backend.prompt({ text: "Hello.", delivery: "prompt" });
    policy = { network: "any", allowHosts: [], reasons: [], sources: [] };
    await backend.prompt({ text: "Again.", delivery: "prompt" });
    const messages = await sent(space);
    expect(messages.find((message) => message.method === "thread/start")?.params).toMatchObject({ approvalPolicy: "never", sandbox: "workspace-write" });
    const turns = messages.filter((message) => message.method === "turn/start");
    expect(turns.map((turn) => [turn.params?.approvalPolicy, turn.params?.sandboxPolicy])).toEqual([
      ["never", { type: "workspaceWrite", networkAccess: false }],
      ["never", { type: "dangerFullAccess" }],
    ]);
  });

  it("refuses the prompt on Windows before it reaches the transcript", async () => {
    const space = await scratch();
    const { backend } = await open(space, { policy: async () => limited, platform: "win32" });
    await expect(backend.prompt({ text: "Hello.", delivery: "prompt" })).rejects.toThrow(/^This project deploys to a server\. Codex on Windows cannot enforce that limit/u);
    expect(await backend.transcript()).toEqual([]);
  });
});

describe("userInput", () => {
  it("names attached files by path and sends images as data URLs", () => {
    expect(userInput("Look", [
      { kind: "file", name: "a.pdf", mimeType: "application/pdf", path: "/repo/a.pdf", size: 1 },
      { kind: "image", name: "b.png", mimeType: "image/png", data: "AAAA", size: 3 },
    ])).toEqual([
      { type: "text", text: "Look\n\nAttached files:\n- /repo/a.pdf", text_elements: [] },
      { type: "image", url: "data:image/png;base64,AAAA" },
    ]);
  });
});

describe("Codex external credential renewal", () => {
  it("restarts between turns and resumes the same persisted thread after credentials change", async () => {
    const space = await scratch();
    let current = true;
    const { backend } = await open(space, { sessionCurrent: async () => current });
    await backend.prompt({ text: "first", delivery: "prompt" });
    const before = (await space.store.get("tau-1"))!.codexThreadId;
    current = false;
    await backend.prompt({ text: "second", delivery: "prompt" });
    const requests = await sent(space);
    expect(requests.filter((entry) => entry.method === "initialize")).toHaveLength(2);
    expect(requests.filter((entry) => entry.method === "thread/start")).toHaveLength(1);
    expect(requests.find((entry) => entry.method === "thread/resume")?.params?.threadId).toBe(before);
    expect((await space.store.get("tau-1"))!.codexThreadId).toBe(before);
    expect(requests.filter((entry) => entry.method === "turn/start")).toHaveLength(2);
  });
});

it("receives native children on the app-server without creating indexed Tau threads or parent messages", async () => {
  const space = await scratch();
  const { backend, events } = await open(space);
  const response = await backend.prompt({ text: "Delegate [scenario:native]", delivery: "prompt" });
  expect(response.assistantText).toBe("hello");
  expect((await backend.transcript()).map((message) => message.text)).toEqual(["Delegate [scenario:native]", "hello"]);
  const native = events.flatMap((event) => event.type === "tool-end" && event.tool.kind === "subagent" ? [event.tool] : []);
  expect(native.at(-1)).toMatchObject({ status: "done", args: { agentId: "native-child", title: "Reviewer", agentStatus: "idle" }, output: "Child answer" });
  expect(await space.store.list()).toHaveLength(1);
});

it.each(["interrupt", "optionalform"])("withdraws an open %s request after process exit and permits session restart", async (scenario) => {
  const space = await scratch();
  const dialogs = backendPrompts("tau-1");
  const { backend, processes } = await open(space, { level: "ask", answer: dialogs.ask, cancelPrompts: dialogs.cancelPrompts });
  const running = backend.prompt({ text: `Run [scenario:${scenario}]`, delivery: "prompt" });
  await dialogs.opened;
  expect(dialogs.ui.hasOpen("tau-1")).toBe(true);
  processes[0]!.kill("SIGKILL");
  await running;
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(dialogs.ui.hasOpen("tau-1")).toBe(false);
  expect(dialogs.ui.replay()).toEqual([]);
  expect(dialogs.events).toContainEqual({ type: "extension-ui-resolved", id: "prompt-1", sessionId: "tau-1" });
  expect(dialogs.answers).toEqual([{ cancelled: true }]);
  expect(backend.state().idle).toBe(true);
  await backend.capabilities.restart!.restart();
  await expect(backend.prompt({ text: "Continue", delivery: "prompt" })).resolves.toMatchObject({ assistantText: "hello" });
});

it("takes the upgrade id, ignoring remote copy and links", () => {
  const base = { id: "first", model: "first", displayName: "First", isDefault: false, hidden: false, defaultReasoningEffort: "low", supportedReasoningEfforts: [] };
  expect(storedModel({ ...base, upgrade: "second" }).upgrade).toBe("second");
  expect(storedModel({ ...base, upgrade: "old", upgradeInfo: { model: "current" } }).upgrade).toBe("current");
});
