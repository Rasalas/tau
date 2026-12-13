import { describe, expect, it } from "vitest";
import { modelPresentation } from "./model-manifest";

describe("model manifest", () => {
  it("marks old generations and leaves undated models unbadged", () => {
    expect(modelPresentation({ provider: "anthropic", id: "claude-fable-5-1" })).toEqual({ legacy: false });
    expect(modelPresentation({ provider: "anthropic", id: "claude-fable-5" })).toEqual({ legacy: false });
    expect(modelPresentation({ provider: "openai-codex", id: "gpt-6-astra" })).toEqual({ legacy: false });
    expect(modelPresentation({ provider: "openai-codex", id: "gpt-5.5-pro" })).toEqual({ legacy: true });
    expect(modelPresentation({ provider: "openai-codex", id: "gpt-5" })).toEqual({ legacy: true });
    expect(modelPresentation({ provider: "openai-codex", id: "gpt-5.3-codex" })).toEqual({ legacy: true });
    expect(modelPresentation({ provider: "openai-codex", id: "gpt-5.6-luna" })).toEqual({ legacy: false });
    expect(modelPresentation({ provider: "anthropic", id: "claude-opus-4-1" })).toEqual({ legacy: true });
    expect(modelPresentation({ provider: "anthropic", id: "claude-haiku-4-5-20251001" })).toEqual({ legacy: false });
    expect(modelPresentation({ provider: "openai-codex", id: "gpt-4.1" })).toEqual({ legacy: true });
    expect(modelPresentation({ provider: "openai-codex", id: "gpt-5.6-sol" })).toEqual({ legacy: false });
    expect(modelPresentation({ provider: "opencode-go", id: "kimi-k2" })).toEqual({ legacy: false });
    expect(modelPresentation({ provider: "google", id: "gemini-3.8-flash" })).toEqual({ legacy: false });
    expect(modelPresentation({ provider: "google", id: "gemini-3.10-pro", availableSince: Date.now() })).toEqual({ legacy: false, badge: "new" });
    expect(modelPresentation({ provider: "openai", id: "o10" })).toEqual({ legacy: false });
    expect(modelPresentation({ provider: "google", id: "gemini-3.5-flash" })).toEqual({ legacy: false });
    expect(modelPresentation({ provider: "google", id: "gemini-3.1-pro-preview" })).toEqual({ legacy: true });
    expect(modelPresentation({ provider: "google", id: "gemini-3-flash-preview" })).toEqual({ legacy: true });
    expect(modelPresentation({ provider: "google", id: "gemini-2.5-pro" })).toEqual({ legacy: true });
    expect(modelPresentation({ provider: "google", id: "gemini-flash-latest" })).toEqual({ legacy: false });
  });

  it("automatically ages out new models and never badges deprecated, incomplete or future releases", () => {
    const now = Date.parse("2026-03-01T12:00Z");
    const present = (releasedAt: string, deprecated = false) => modelPresentation({ provider: "acme", id: "latest", releasedAt, deprecated }, undefined, now);
    expect(present("2026-02-02").badge).toBe("new");
    expect(present("2026-02-01").badge).toBeUndefined();
    expect(present("2026-03-01", true)).toEqual({ legacy: true });
    for (const date of ["2026-03-02", "2026-02-29", "2026-03", "bad"]) expect(present(date).badge).toBeUndefined();
  });

  it("takes a manifest of its own, matching providers by string or pattern", () => {
    const manifest = [{ provider: /acme/u, id: /^old/u, status: "legacy" as const }, { id: /^shiny/u, badge: "new" as const }];
    expect(modelPresentation({ provider: "acme-cloud", id: "old-1" }, manifest).legacy).toBe(true);
    expect(modelPresentation({ provider: "other", id: "old-1" }, manifest).legacy).toBe(false);
    expect(modelPresentation({ provider: "other", id: "shiny-2" }, manifest).badge).toBe("new");
  });
});
