import { describe, expect, it, vi } from "vitest";
import { PI_AGENT_RUNTIME_ADAPTER } from "./runtime-adapters.js";
import { PiThreadRuntimeBackend } from "./thread-runtime-backend.js";
import { blockedPiLogin, modelLogin } from "./model-login.js";

describe("modelLogin", () => {
  it("marks a provider the runtime reaches through a subscription login", () => {
    const runtime = { isUsingSubscription: (provider: string) => provider === "anthropic" };
    expect(modelLogin(runtime, "anthropic")).toBe("subscription");
    expect(modelLogin(runtime, "opencode-go")).toBeUndefined();
  });

  it("stays quiet for a runtime that cannot say, or that throws", () => {
    expect(modelLogin(undefined, "anthropic")).toBeUndefined();
    expect(modelLogin({}, "anthropic")).toBeUndefined();
    expect(modelLogin({ isUsingSubscription: () => { throw new Error("no snapshot"); } }, "anthropic")).toBeUndefined();
  });
});

it("preserves API keys, unrelated logins and enterprise Google OAuth, blocking direct Pi use of Antigravity OAuth", () => {
  const oauth = { isUsingOAuth: () => true };
  const plan = { ...oauth, isUsingSubscription: () => true };
  expect(blockedPiLogin(oauth, "google-antigravity")).toBe(true);
  expect(blockedPiLogin(plan, "google")).toBe(true);
  expect(blockedPiLogin(oauth, "google")).toBe(false);
  expect(blockedPiLogin(plan, "openai-codex")).toBe(false);
  expect(blockedPiLogin({ isUsingOAuth: () => false }, "google-antigravity")).toBe(false);
});

it("guards a restored Pi thread, model selection and compaction before calling Pi", async () => {
  const model = { provider: "google-antigravity", id: "gemini", name: "Gemini" };
  const modelRuntime = { getModel: () => model, getAvailable: async () => [model], isUsingOAuth: () => true };
  const session = { model, modelRuntime, prompt: vi.fn(), compact: vi.fn(), setModel: vi.fn() };
  const backend = new PiThreadRuntimeBackend({ session } as never, PI_AGENT_RUNTIME_ADAPTER, {} as never);
  await expect(backend.models()).resolves.toEqual([]);
  await expect(backend.prompt({ text: "go", delivery: "prompt" })).rejects.toThrow("Settings → Runtimes → Antigravity");
  await expect(backend.capabilities.catalogWrite!.setModel(model.provider, model.id)).rejects.toThrow("Antigravity");
  await expect(backend.capabilities.compaction!.compact()).rejects.toThrow("Antigravity");
  expect(session.prompt).not.toHaveBeenCalled();
  expect(session.setModel).not.toHaveBeenCalled();
  expect(session.compact).not.toHaveBeenCalled();
});
