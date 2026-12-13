import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostRuntimeBackendProvider } from "tau/host-extension";
import { activateHostKit, type PublishedKitEvent } from "../../src/main/test-support/host-kit-harness.js";
import createAntigravityHostExtension from "./host.js";
import { agentEnvironment, profileTokenPath, type AntigravityProfile } from "./profile.js";
import { googleLoginState, loginCode } from "./cli-login.js";
import { AntigravitySignInSettings, credentialEnvironment } from "./sign-in.js";
import type { AntigravitySessionInput, AntigravitySessionLike } from "./thread-backend.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

type Flow = { flowId: string; phase: string; browser?: { url: string }; prompt?: { id: string; message: string }; message?: string };
type Report = { methods: Array<{ id: string; unavailable?: string }>; account?: { signedIn: boolean; label?: string; detail?: string }; flow?: Flow };

const login = "https://accounts.google.com/o/oauth2/auth?response_type=code&state=st-1&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback";
const redirectUri = "https://antigravity.google/oauth-callback";

async function harness(env: NodeJS.ProcessEnv = {}) {
  const directory = await mkdtemp(join(tmpdir(), "tau-agy-sign-in-"));
  directories.push(directory);
  // The registry gives the kit its own folder under the state root.
  const stateDir = join(directory, "state", "tau.antigravity");
  const binary = join(directory, "bin", "agy");
  await mkdir(join(directory, "bin"), { recursive: true });
  await writeFile(binary, `#!/bin/sh
if [ "$1" = --version ]; then echo 1.5.29; exit 0; fi
if [ "$1" = usage ] && [ "$2" = --json ]; then
  if [ "$TEST_KEYRING" = 1 ]; then
    if [ "$TEST_JSON_DENIED" = 1 ]; then echo '{"status":"PERMISSION_DENIED","error":"private diagnostics"}'; exit 1; fi
    echo "Please sign in: private diagnostics" >&2; exit 1
  fi
  test -f "$HOME/.gemini/antigravity-cli/antigravity-oauth-token" || exit 1
  echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini","buckets":[{"id":"a","window":"5h","remaining_fraction":0.25}]}]}}}'
  exit 0
fi
[ "$1" = acp ] && [ "$3" = "$GEMINI_HOME" ] && [ "$5" = antigravity-acp ] && [ "$6" = --login ] || exit 1
echo '  ${login}'
read -r code
[ "$code" = 4/0abc ] || exit 1
[ "$TEST_KEYRING" = 1 ] && exit 0
echo '{}' > "$GEMINI_HOME/antigravity-acp/antigravity-oauth-token"
`, { mode: 0o755 });
  const opened: Array<AntigravitySessionInput & { profile: AntigravityProfile }> = [];
  const session = { close: async () => undefined, logout: async () => { await rm(profileTokenPath(stateDir), { force: true }); } } as unknown as AntigravitySessionLike;
  const openSession = vi.fn(async (input: AntigravitySessionInput & { profile: AntigravityProfile }): Promise<AntigravitySessionLike> => {
    opened.push(input);
    return session;
  });
  const events: PublishedKitEvent[] = [];
  const backends: HostRuntimeBackendProvider[] = [];
  const registry = await activateHostKit(createAntigravityHostExtension({ openSession: openSession as never, sessionsDir: join(directory, "sessions"), env: { TAU_ANTIGRAVITY_ACP_COMMAND: binary, ...env }, platform: "darwin", arch: "arm64", geminiDir: join(directory, "gemini") }), {
    stateDir: join(directory, "state"),
    findCommand: () => undefined,
    noteSubprocess: vi.fn(),
    registerRuntimeBackend: (provider) => { backends.push(provider); return () => { backends.splice(backends.indexOf(provider), 1); }; },
    mcp: { registerTools: () => () => undefined, gate: () => () => undefined, connect: async () => undefined },
  }, (event) => events.push(event));
  const flowWhere = async (test: (flow: Flow) => boolean) => {
    let found: Flow | undefined;
    await vi.waitFor(() => {
      found = events.filter((event) => event.name === "sign-in").map((event) => (event.payload as { flow?: Flow }).flow).reverse().find((flow) => flow !== undefined && test(flow));
      expect(found).toBeDefined();
    });
    return found!;
  };
  const finalReport = async (flowId: string) => {
    let found: Report | undefined;
    await vi.waitFor(() => {
      found = events.filter((event) => event.name === "sign-in").map((event) => (event.payload as { report?: Report }).report).find((report) => report?.flow?.flowId === flowId);
      expect(found).toBeDefined();
    });
    return found!;
  };
  return { registry, backends, opened, stateDir, events, flowWhere, finalReport };
}

describe("Antigravity sign-in", () => {
  it("serializes concurrent updates without restoring revoked quota access", async () => {
    const { stateDir } = await harness();
    const file = join(stateDir, "preferences.json");
    const settings = new AntigravitySignInSettings(file);
    await settings.save({ limitsId: "18dff633-82ac-433a-b7eb-ac584255c589" });
    await Promise.all([settings.save({ limitsId: undefined, loginRequired: true }), settings.save({ gcpProject: "acme-dev" })]);
    expect(new AntigravitySignInSettings(file).current).toEqual({ method: "oauth-personal", loginRequired: true, gcpProject: "acme-dev" });
  });

  it("offers the native methods and says what each still needs", async () => {
    const { registry } = await harness();
    const report = await registry.invoke("tau.antigravity", "sign-in-state") as Report;
    expect(report.methods.map((method) => [method.id, method.unavailable])).toEqual([
      ["oauth-personal", undefined],
      ["gemini-api-key", "Set GEMINI_API_KEY in your shell profile and restart Tau; Tau stores no key."],
      ["agent-platform", "Set GOOGLE_API_KEY in your shell profile, or a Google Cloud project and location below."],
    ]);
    expect(report.account).toEqual({ signedIn: false });
  });

  it("lets the native CLI complete Google sign-in with a matching redirect", async () => {
    const { registry, stateDir, flowWhere, finalReport, backends } = await harness();
    const before = backends[0];
    const started = await registry.invoke("tau.antigravity", "sign-in", { method: "oauth-personal" }) as Flow;
    const waiting = await flowWhere((flow) => flow.flowId === started.flowId && flow.prompt !== undefined);
    expect(waiting.browser?.url).toBe(login);

    await registry.invoke("tau.antigravity", "sign-in-respond", { flowId: started.flowId, value: `${redirectUri}?state=other&code=x` });
    const again = await flowWhere((flow) => flow.flowId === started.flowId && flow.prompt?.id === "p2");
    expect(again.prompt?.message).toMatch(/does not match/u);

    await registry.invoke("tau.antigravity", "sign-in-respond", { flowId: started.flowId, value: `${redirectUri}?state=st-1&code=4%2F0abc&scope=openid` });
    const report = await finalReport(started.flowId);
    expect(report.flow).toMatchObject({ phase: "succeeded", message: "Signed in with the Google account." });
    expect(report.account).toMatchObject({ signedIn: true, label: "Google account" });
    await expect(readFile(profileTokenPath(stateDir), "utf8")).resolves.toBe("{}\n");
    // Registered anew, so the host asks the runtime again.
    expect(backends).toHaveLength(1);
    expect(before).toBeDefined();

    let limits!: () => Promise<unknown>;
    await registry.activate({ id: "tau.usage", name: "Usage", activate(context) { limits = () => context.invokeHostExtension("tau.antigravity", "usage-limits"); } });
    await expect(limits()).resolves.toEqual({ accounts: [] });
    await registry.invoke("tau.antigravity", "set-limits", { enabled: true });
    await expect(limits()).resolves.toMatchObject({ accounts: [{ windows: [{ label: "Gemini · 5-hour", usedPercent: 75 }] }] });
    await expect(readFile(profileTokenPath(stateDir), "utf8")).resolves.toBe("{}\n");
    const out = await registry.invoke("tau.antigravity", "sign-out") as Report & { note?: string };
    await expect(limits()).resolves.toEqual({ accounts: [] });
    expect(out).toMatchObject({ account: { signedIn: false }, note: "Signed out of Antigravity." });
  });

  it.each(["1", "0"])("stops keyring quota checks after explicit refusal (JSON %s)", async (json) => {
    const { registry, flowWhere, finalReport, stateDir } = await harness({ TEST_KEYRING: "1", TEST_JSON_DENIED: json });
    await expect(registry.invoke("tau.antigravity", "set-limits", { enabled: true })).rejects.toThrow("Sign in with Google");
    const started = await registry.invoke("tau.antigravity", "sign-in", { method: "oauth-personal" }) as Flow;
    await flowWhere((flow) => flow.flowId === started.flowId && !!flow.prompt);
    await registry.invoke("tau.antigravity", "sign-in-respond", { flowId: started.flowId, value: "4/0abc" });
    expect((await finalReport(started.flowId)).account?.signedIn).toBe(true);
    await expect(readFile(profileTokenPath(stateDir))).rejects.toMatchObject({ code: "ENOENT" });
    let limits!: () => Promise<unknown>;
    await registry.activate({ id: "tau.usage", name: "Usage", activate(context) { limits = () => context.invokeHostExtension("tau.antigravity", "usage-limits"); } });
    await registry.invoke("tau.antigravity", "set-limits", { enabled: true });
    const answer = await limits();
    expect(answer).toMatchObject({ accounts: [{ unavailable: { reason: "unsupported" } }] });
    expect(JSON.stringify(answer)).not.toContain("private diagnostics");
    await expect(limits()).resolves.toEqual({ accounts: [] });
    await expect(registry.invoke("tau.antigravity", "status")).resolves.toMatchObject({ limitsEnabled: false });
  });

  it("cancels a Google sign-in nobody finished, and ends the agent it started", async () => {
    const { registry, stateDir, flowWhere } = await harness();
    const started = await registry.invoke("tau.antigravity", "sign-in", { method: "oauth-personal" }) as Flow;
    await flowWhere((flow) => flow.flowId === started.flowId && flow.browser !== undefined);
    await registry.invoke("tau.antigravity", "sign-in-cancel", { flowId: started.flowId });
    await expect(readFile(profileTokenPath(stateDir))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("connects with a Gemini API key from the environment, and forgets the choice on sign-out", async () => {
    const { registry, finalReport } = await harness({ GEMINI_API_KEY: "AIza-fake" });
    const started = await registry.invoke("tau.antigravity", "sign-in", { method: "gemini-api-key" }) as Flow;
    const report = await finalReport(started.flowId);
    expect(report.account).toEqual({ signedIn: true, label: "Gemini API key", detail: "GEMINI_API_KEY from your environment", canSignOut: true });
    await expect(registry.invoke("tau.antigravity", "status")).resolves.toMatchObject({ signedIn: true, authMethod: "gemini-api-key" });
    const out = await registry.invoke("tau.antigravity", "sign-out") as Report & { note?: string };
    expect(out.note).toMatch(/no longer uses the Gemini API key/u);
    await expect(registry.invoke("tau.antigravity", "status")).resolves.toMatchObject({ authMethod: "oauth-personal" });
  });

  it("keeps the Google Cloud project for Enterprise, refuses a malformed one and hands it to the agent's profile", async () => {
    const { registry, opened, events, finalReport } = await harness();
    await expect(registry.invoke("tau.antigravity", "set-sign-in", { gcpProject: "Not A Project", gcpLocation: "us-central1" })).rejects.toThrow(/no Google Cloud project name/u);
    await registry.invoke("tau.antigravity", "set-sign-in", { gcpProject: "acme-dev", gcpLocation: "us-central1" });
    const published = events.filter((event) => event.name === "sign-in").at(-1)?.payload as { report?: Report };
    expect(published.report?.methods.find((method) => method.id === "agent-platform")?.unavailable).toBeUndefined();

    const started = await registry.invoke("tau.antigravity", "sign-in", { method: "agent-platform" }) as Flow;
    await finalReport(started.flowId);
    const settings = JSON.parse(await readFile(opened.at(-1)!.profile.settingsPath, "utf8")) as unknown;
    expect(settings).toEqual({ auth: { type: "agent-platform" }, gcp: { project: "acme-dev", location: "us-central1" } });
  });
});

describe("the agent's environment", () => {
  const profile = { geminiHome: "/p", acpDirectory: "/p/a", tokenPath: "/p/a/t", settingsPath: "/p/a/s" };
  it("passes on only the chosen method's credential from the user's environment", () => {
    const base = { PATH: "/bin", GEMINI_API_KEY: "g", GOOGLE_API_KEY: "k", GOOGLE_APPLICATION_CREDENTIALS: "/adc.json" };
    expect(agentEnvironment(base, profile)).not.toHaveProperty("GEMINI_API_KEY");
    const key = agentEnvironment(base, profile, credentialEnvironment(base, { method: "gemini-api-key" }));
    expect(key).toMatchObject({ GEMINI_API_KEY: "g" });
    expect(key).not.toHaveProperty("GOOGLE_API_KEY");
    expect(credentialEnvironment(base, { method: "agent-platform" })).toEqual({ GOOGLE_API_KEY: "k", GOOGLE_APPLICATION_CREDENTIALS: "/adc.json" });
    expect(credentialEnvironment(base, { method: "oauth-personal" })).toEqual({});
  });

  it("accepts only a single Google login and a matching code", () => {
    expect(googleLoginState(login)).toBe("st-1");
    expect(googleLoginState(login.replace("accounts.google.com", "example.org"))).toBeUndefined();
    expect(googleLoginState(login + "&state=other")).toBeUndefined();
    expect(googleLoginState(login.replace("antigravity.google", "example.org"))).toBeUndefined();
    expect(loginCode("4/0abc", "st-1")).toBe("4/0abc");
    for (const response of ["a\nb", "https://other.invalid/?state=st-1&code=x", `${redirectUri}?state=st-1&code=a&code=b`, `${redirectUri}?state=other&code=a`]) {
      expect(loginCode(response, "st-1")).toBeUndefined();
    }
  });
});
