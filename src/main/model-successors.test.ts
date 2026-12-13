import { describe, expect, it } from "vitest";
import type { UiModel } from "../shared/contracts.js";
import { modelChanges } from "./model-successors.js";

const now = Date.parse("2026-02-01");
const row = (id: string, extra?: Partial<UiModel>): UiModel => ({ id, provider: "gateway", name: id, ...extra });

describe("newly available models", () => {
  it.each([
    ["gpt-6.2-astra", "gpt-6.3-astra"], ["claude-opus-4-6", "claude-opus-4-7"],
    ["gemini-3.1-pro", "gemini-3.10-pro"], ["deepseek-v3.2", "deepseek-v4"],
    ["z-ai/glm-5.1", "z-ai/glm-5.2"], ["qwen3.6-72b", "qwen3.7-72b"],
    ["grok-4", "grok-5"], ["acme-12-reason", "acme-13-reason"],
  ])("recognizes %s → %s without provider-specific update lists", (a, b) => {
    const models = [row(a), row(b)];
    expect(modelChanges(models, [], now)).toEqual(models);
    const changed = modelChanges(models, [row(a)], now);
    expect(changed[0]?.upgrade).toBe(b);
    expect(changed[1]?.availableSince).toBe(now);
    expect(modelChanges(models, changed, now + 60_000)).toEqual(changed);
    expect(modelChanges(models, changed, now + 28 * 86_400_000)[0]?.upgrade).toBeUndefined();
  });

  it("uses a recent release on first run, prefers explicit successors, and ignores unavailable targets", () => {
    const older = row("test-1", { upgrade: "renamed" });
    const direct = row("renamed");
    const newer = row("test-2", { releasedAt: "2026-01-30" });
    expect(modelChanges([older, newer, direct], [], now)[0]?.upgrade).toBe(direct.id);
    expect(modelChanges([older, newer], [], now)[0]?.upgrade).toBe(newer.id);
    expect(modelChanges([older], [], now)[0]?.upgrade).toBeUndefined();
    expect(modelChanges([older, { ...direct, provider: "other" }], [older], now)[1]?.availableSince).toBeUndefined();
  });

  it("keeps the newest compatible version when a higher version is on another plan or in the future", () => {
    const a = row("series-1", { billing: "subscription" });
    const b = { ...a, id: "series-2" };
    const paid = row("series-3", { billing: "api-key" });
    const future = { ...a, id: "series-4", releasedAt: "2026-03-01" };
    expect(modelChanges([a, b, paid, future], [a], now)[0]?.upgrade).toBe(b.id);
  });

  it("still offers the newest compatible version when a later release reduces context", () => {
    const a = row("series-1", { contextWindow: 500_000 });
    const large = row("series-2", { contextWindow: 500_000 });
    const small = row("series-3", { contextWindow: 100_000 });
    expect(modelChanges([a, small, large], [a], now)[0]?.upgrade).toBe(large.id);
    expect(modelChanges([a, large, small], [a], now)[1]?.upgrade).toBeUndefined();
  });

  it("does not mistake another size, plan, snapshot, modality, preview, or context downgrade for a successor", () => {
    const a = row("acme/model-1-7b", { contextWindow: 100, maxOutput: 40, images: true, reasoning: true, billing: "free" });
    const b = { ...a, id: "acme/model-2-7b" };
    for (const change of [
      { id: "acme/model-2-70b" }, { id: "acme/model-2-7b-preview" }, { id: "other/model-2-7b" },
      { id: "acme/model-1-7b-20260130" }, { provider: "elsewhere" }, { billing: "api-key" as const },
      { contextWindow: 50 }, { maxOutput: 20 }, { images: false }, { reasoning: false }, { deprecated: true },
      { releasedAt: "2026-02-02" }, { releasedAt: "2025-11-15" },
    ]) expect(modelChanges([a, { ...b, ...change }], [a], now)[0]?.upgrade).toBeUndefined();
    expect(modelChanges([row("alpha-8b"), row("alpha-70b")], [row("alpha-8b")], now)[0]?.upgrade).toBeUndefined();
  });
});
