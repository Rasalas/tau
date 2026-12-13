import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelDirectory } from "./model-directory.js";

const sources = {
  openai: { models: {
    star: { name: "Star", limit: { context: 240_000, output: 10_000 }, cost: { input: 1, output: 2, cache_read: 0.1 },
      modalities: { input: ["text", "image"] }, reasoning: true, release_date: "2026-03-20", url: "https://not-saved.invalid" },
    retired: { name: "Retired", status: "deprecated", release_date: "2026-02-31" },
    invalid: { name: "Bad\u0000Name" },
  } },
  opencode: { npm: "@ai-sdk/openai", models: { example: { name: "Example", tool_call: true, release_date: "2026-03" } } },
  unknown: { models: { "vendor/star": { name: "Also Star", release_date: "2026-03-19" } } },
};
const ok = () => Response.json(sources, { headers: { etag: '"catalog-1"' } });
const directories: string[] = [];
async function scratch() {
  const folder = await mkdtemp(join(tmpdir(), "tau-model-directory-"));
  directories.push(folder);
  return join(folder, "directory.json");
}
afterEach(() => Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))).then(() => undefined));

describe("ModelDirectory", () => {
  it("shares a request, persists only display data and revalidates the disk copy by ETag every six hours", async () => {
    const file = await scratch();
    let time = 0;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async () => ok())
      .mockImplementation(async () => new Response(null, { status: 304 }));
    const options = { file, fetch, now: () => time };
    const source = new ModelDirectory(options);
    const first = source.refresh();
    expect(source.refresh()).toBe(first);
    expect(await first).toBe(true);
    expect(await readFile(file, "utf8")).not.toContain("not-saved.invalid");
    const restored = new ModelDirectory(options);
    await restored.load();
    expect(restored.lookup("openai-codex", "star")).toEqual({
      name: "Star", contextWindow: 240_000, maxOutput: 10_000, price: { input: 1, output: 2, cacheRead: 0.1 },
      reasoning: true, images: true, releasedAt: "2026-03-20",
    });
    expect(restored.lookup("openai", "invalid")).toBeUndefined();
    expect(restored.lookup("openai", "retired")).toEqual({ name: "Retired", deprecated: true });
    expect(restored.releasedAt("star")).toBe("2026-03-19");
    expect(restored.lookup("unknown", "vendor/star")).toBeUndefined();
    expect(restored.openCode).toMatchObject({ opencode: { models: { example: { name: "Example", tool_call: true } } } });
    time += 6 * 3_600_000 - 1;
    expect(await restored.refresh()).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    time++;
    expect(await restored.refresh()).toBe(false);
    expect(fetch).toHaveBeenLastCalledWith("https://models.dev/api.json", expect.objectContaining({ headers: { "If-None-Match": '"catalog-1"' } }));
    expect(await new ModelDirectory(options).refresh()).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
    await restored.refresh(true);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("keeps the previous data on outage, partial content, broken JSON or excessive response size", async () => {
    const file = await scratch();
    await writeFile(file, "{");
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(async () => ok())
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(Response.json({ openai: sources.openai }))
      .mockResolvedValueOnce(new Response("{"))
      .mockResolvedValueOnce(Response.json(sources, { headers: { "content-length": "50000000" } }));
    const log = vi.fn();
    const directory = new ModelDirectory({ file, fetch, log });
    expect(await directory.refresh()).toBe(true);
    const bytes = await readFile(file, "utf8");
    for (let i = 0; i < 4; i++) expect(await directory.refresh(true)).toBe(false);
    expect(log).toHaveBeenCalledTimes(4);
    expect(await readFile(file, "utf8")).toBe(bytes);
    expect(directory.lookup("opencode", "example")?.releasedAt).toBe("2026-03");
  });
});
