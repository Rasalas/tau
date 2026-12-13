import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { followModelCatalog } from "./model-updates.js";
import { modelDetails, modelReleaseDate, useModelCatalog } from "./pi-model-runtime.js";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("updates unattended, shares manual refreshes, and reopens offline without any requests", async () => {
  const folder = await mkdtemp(join(tmpdir(), "tau-catalog-schedule-"));
  cleanups.push(() => rm(folder, { recursive: true, force: true }), () => useModelCatalog(undefined, folder));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const env = {
    TAU_MODEL_CATALOG_KEY: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
    TAU_MODEL_CATALOG_URL: "https://catalog.test/models.json",
  };
  let revision = 1;
  const fetch = vi.fn(async (url: string) => {
    if (url === "https://models.dev/api.json") return Response.json({ openai: { models: { star: { name: "Star" } } } });
    const text = JSON.stringify({ schema: 1, revision, models: [{ provider: "openai", id: "star", name: "Star", since: "2026-03-0" + revision }] });
    return new Response(url.endsWith(".sig") ? sign(null, Buffer.from(text), privateKey).toString("base64") : text);
  });
  vi.stubGlobal("fetch", fetch);
  const options = { folder, agentDir: folder, env, changed: vi.fn(), log: vi.fn(), revalidate: vi.fn(async () => {}), delayMs: 1 };
  const host = followModelCatalog(options);
  cleanups.push(() => host.dispose());
  await vi.waitFor(() => expect(options.revalidate).toHaveBeenCalledWith(0));
  expect(modelReleaseDate("star")).toBe("2026-03-01");
  revision++;
  await Promise.all([host.refresh(), host.refresh()]);
  expect(fetch).toHaveBeenCalledTimes(6);
  expect(modelReleaseDate("star")).toBe("2026-03-02");
  expect(host.status()).toMatchObject({ state: "ready", checkedAt: expect.any(Number) });
  fetch.mockRejectedValue(new Error("network down"));
  await host.refresh();
  expect(host.status()).toMatchObject({ state: "stale" });
  host.dispose();
  useModelCatalog(undefined, folder);
  const offline = followModelCatalog({ ...options, env: { ...env, PI_OFFLINE: "1" } });
  cleanups.push(() => offline.dispose());
  await offline.ready;
  await offline.refresh();
  expect(offline.status()).toMatchObject({ state: "offline", checkedAt: expect.any(Number) });
  expect(fetch).toHaveBeenCalledTimes(9);
  expect(modelReleaseDate("star")).toBe("2026-03-02");
  expect(modelDetails("openai", "star")?.name).toBe("Star");
  expect(options.changed).toHaveBeenLastCalledWith(true);
});

it("catches up once after sleep and retries only a failed source with increasing delays", async () => {
  const folder = await mkdtemp(join(tmpdir(), "tau-catalog-resume-"));
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  cleanups.push(() => rm(folder, { recursive: true, force: true }), () => { vi.useRealTimers(); });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const env = {
    TAU_MODEL_CATALOG_KEY: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"),
    TAU_MODEL_CATALOG_URL: "https://catalog.test/models.json",
  };
  let online = false;
  const text = JSON.stringify({ schema: 1, revision: 1, models: [{ provider: "openai", id: "star", name: "Star" }] });
  const fetch = vi.fn(async (url: string) => {
    if (url === "https://models.dev/api.json") {
      if (!online) throw new Error("offline");
      return Response.json({ openai: { models: { star: { name: "Star" } } } });
    }
    return new Response(url.endsWith(".sig") ? sign(null, Buffer.from(text), privateKey).toString("base64") : text);
  });
  vi.stubGlobal("fetch", fetch);
  const revalidate = vi.fn(async () => {});
  const host = followModelCatalog({ folder, agentDir: folder, env, changed: vi.fn(), log: vi.fn(), revalidate });
  cleanups.push(() => host.dispose());
  await host.ready;
  host.catchUp();
  expect(fetch).not.toHaveBeenCalled();
  vi.setSystemTime(Date.now() + 8 * 60 * 60_000);
  host.catchUp();
  host.catchUp();
  await vi.waitFor(() => expect(revalidate).toHaveBeenCalledOnce());
  expect(host.status().state).toBe("stale");
  expect(fetch).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(revalidate).toHaveBeenCalledOnce();
  online = true;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(60_000);
  await vi.waitFor(() => expect(revalidate).toHaveBeenCalledTimes(2));
  expect(host.status().state).toBe("ready");
  expect(fetch).toHaveBeenCalledTimes(5);
  host.dispose();
  await vi.advanceTimersByTimeAsync(8 * 60 * 60_000);
  host.catchUp();
  expect(fetch).toHaveBeenCalledTimes(5);
});
