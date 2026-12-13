import { describe, expect, it } from "vitest";
import { additions, nextCatalog, verifyPackage } from "./refresh-model-catalog.mjs";
import { parseModelCatalog } from "../../src/main/model-catalog.js";

const base = {
  id: "chat-1", name: "Chat 1", type: "chat", provider: "openai", api: "openai-responses", baseUrl: "https://example.test",
  reasoning: true, input: ["text"], contextWindow: 80_000, maxTokens: 10_000, cost: { input: 1, output: 2 },
};
const fresh = {
  ...base, id: "chat-2", name: "Chat 2", headers: { authorization: "discard" }, input: ["image", "text", "audio"],
  thinkingLevelMap: { minimal: null, max: "max", unknown: "discard" },
};
const seed = { schema: 1, revision: 1, models: [] };

describe("scheduled model discovery", () => {
  it("uses only the host's data format and the same provider, endpoint, API and reasoning mode", () => {
    const models = additions("openai", [base], [base, fresh, fresh], "1.2.3");
    expect(models).toEqual([{
      provider: "openai", id: "chat-2", name: "Chat 2", like: "chat-1", contextWindow: 80_000, maxOutput: 10_000,
      reasoning: true, input: ["text", "image"], thinkingLevels: ["low", "medium", "high", "max"],
      price: { input: 1, output: 2 }, source: "https://www.npmjs.com/package/@earendil-works/pi-ai/v/1.2.3",
    }]);
    expect(parseModelCatalog(nextCatalog(seed, seed, models)).models).toEqual(models);
    for (const patch of [
      { provider: "other" }, { type: "image" }, { status: "deprecated" }, { reasoning: false }, { input: ["audio"] },
      { api: "new" }, { baseUrl: "https://other.invalid" }, { name: "bad\nname" }, { id: "../bad" },
      { cost: { input: -1, output: 2 } }, { contextWindow: 0 }, { maxTokens: 100_000_001 },
    ]) expect(additions("openai", [base], [{ ...fresh, ...patch }], "1.2.3")).toEqual([]);
    expect(additions("google-antigravity", [{ ...base, provider: "google-antigravity" }], [{ ...fresh, provider: "google-antigravity" }], "1.2.3")).toEqual([]);
  });

  it("avoids releases for unchanged models, increments once for a change and keeps reviewed exceptions", () => {
    const generated = additions("openai", [base], [fresh], "1.2.3");
    const previous = JSON.parse(nextCatalog(seed, seed, generated));
    expect(previous.revision).toBe(2);
    expect(nextCatalog(seed, previous, additions("openai", [base], [fresh], "1.2.4"))).toBeUndefined();
    const custom = { ...seed, models: [{ ...generated[0], name: "Custom name" }] };
    const catalog = JSON.parse(nextCatalog(custom, previous, generated));
    expect(catalog).toEqual({ ...custom, revision: 3 });
    expect(nextCatalog(custom, catalog, generated)).toBeUndefined();
  });

  it("rejects unverified packages and a release name that could change the request URL", () => {
    const metadata = { name: "@earendil-works/pi-ai", version: "1.2.3", dist: { integrity: "sha512-" + "a".repeat(86) + "==", signatures: [{ sig: "AA==" }] } };
    expect(() => verifyPackage(metadata)).toThrow("signature");
    expect(() => verifyPackage({ ...metadata, dist: { ...metadata.dist, signatures: [{ sig: { length: 10 } }] } })).toThrow("signature");
    expect(() => verifyPackage({ ...metadata, version: "1.0.0" })).toThrow("metadata");
    expect(() => verifyPackage({ ...metadata, version: "../other" })).toThrow("metadata");
  });
});
