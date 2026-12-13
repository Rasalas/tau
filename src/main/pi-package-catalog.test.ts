import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create } from "tar";
import { afterEach, expect, it, vi } from "vitest";
import { PiPackageCatalog, readPackageModels } from "./pi-package-catalog.js";
import * as release from "./pi-release-data.js";
import type { ModelCatalog } from "./model-catalog.js";

const signed = {
  name: "@earendil-works/pi-ai", version: "1.10.0",
  dist: {
    integrity: "sha512-hLqgzg3X5kNHgNAHo38LX/er0U3nDpsoO/bWRpGu79LcHzXv95oN1kuGx3xJBBIOu4TdEWhbZ0os2Bz7DEon8g==",
    signatures: [{ sig: "MEUCIQDVePybPcPg4odgJdtnwS7qG94eW8//5X55kmZyDV8rwwIgcPlkeQzoSIWjCcLRjsV2H5OgfGLDmTl73y23WAA0k2w=" }],
  },
};
const files: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(files.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture(providers: readonly string[] = release.PROVIDERS) {
  const dir = await mkdtemp(join(tmpdir(), "tau-model-release-"));
  files.push(dir);
  const path = join(dir, "package/dist/providers/data");
  await mkdir(path, { recursive: true });
  const api = "openai-responses";
  for (const provider of providers) {
    const model = { type: "chat", id: "future-1", provider, api, baseUrl: "https://api.openai.com/v1", name: "Future", reasoning: true, input: ["text"], contextWindow: 8192, maxTokens: 4096, cost: { input: 1, output: 2 } };
    await writeFile(join(path, provider + ".json"), JSON.stringify({ [api]: { "chat:future-1": model } }));
  }
  await writeFile(join(dir, "package/index.js"), 'throw new Error("never import the downloaded package")');
  await create({ cwd: dir, file: join(dir, "data.tgz"), gzip: true }, ["package"]);
  const bytes = await readFile(join(dir, "data.tgz"));
  return { file: join(dir, "models.json"), bytes };
}

it("checks npm's signature and digest before parsing anything from disk or the network", async () => {
  await expect(readPackageModels(signed, Buffer.from("tampered"))).rejects.toThrow("integrity mismatch");
  await expect(readPackageModels({ ...signed, version: "1.11.0" }, Buffer.alloc(0))).rejects.toThrow("signature");
});

it("uses the current published feed without downloading an archive", async () => {
  const fetch = vi.fn(async () => Response.json(signed));
  const source = new PiPackageCatalog({ file: "", fetch, log: vi.fn() });
  const current: ModelCatalog = { schema: 1, revision: 3, models: [{ id: "a", provider: "b", name: "A", source: release.PACKAGE_PAGE + signed.version }] };
  expect(await source.refresh(current, false)).toBe(false);
  expect(source.lastCheckFailed).toBe(false);
  expect(fetch).toHaveBeenCalledOnce();
  expect(source.merge(current)).toBe(current);
});

it("keeps updating other providers after a retirement but rejects an unrecognized archive layout", async () => {
  vi.spyOn(release, "verifyPackage").mockImplementation(() => {});
  const read = async (providers: string[]) => {
    const { bytes } = await fixture(providers);
    const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
    return readPackageModels({ ...signed, dist: { ...signed.dist, integrity } }, bytes);
  };
  await expect(read(["openai", "other"])).resolves.toMatchObject([{ provider: "openai", id: "future-1" }]);
  await expect(read(["other"])).rejects.toThrow("Missing Pi provider data");
});

it("fills gaps without Pages, rechecks cached bytes offline and rejects a downgrade or outage", async () => {
  const { bytes, file } = await fixture();
  // Only the synthetic archive requires a substitute registry signature.
  vi.spyOn(release, "verifyPackage").mockImplementation(() => {});
  const metadata = { ...signed, dist: { ...signed.dist, integrity: "sha512-" + createHash("sha512").update(bytes).digest("base64") } };
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(new Response(new Uint8Array(bytes))).mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(Response.json({ ...metadata, version: "1.2.0" })).mockRejectedValue(new Error("offline"));
  let now = 100;
  const options = { file, fetch, now: () => now, log: vi.fn() };
  const source = new PiPackageCatalog(options);
  expect(await source.refresh(undefined, false)).toBe(true);
  expect(fetch).toHaveBeenNthCalledWith(2, release.REGISTRY + "/-/pi-ai-1.10.0.tgz", expect.objectContaining({ credentials: "omit", redirect: "error" }));
  const rows = source.merge(undefined)?.models;
  expect(rows).toMatchObject([{ provider: "openai", id: "future-1", name: "Future" }]);
  const reviewed: ModelCatalog = { schema: 1, revision: 2, models: [{ provider: "openai", id: "future-1", name: "Reviewed" }] };
  expect(source.merge(reviewed)).toEqual(reviewed);
  const restored = new PiPackageCatalog(options);
  await restored.load(undefined);
  expect(restored.merge(undefined)?.models).toEqual(rows);
  now += 6 * 3_600_000 - 1;
  await restored.refresh(undefined, false);
  expect(fetch).toHaveBeenCalledTimes(2);
  now++;
  await restored.refresh(undefined, false);
  expect(fetch).toHaveBeenCalledTimes(3);
  for (let i = 0; i < 2; i++) {
    await restored.refresh(undefined, true);
    expect(restored.lastCheckFailed).toBe(true);
    expect(restored.merge(undefined)?.models).toEqual(rows);
  }
  const saved = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...saved, archive: "AA==" }));
  const corrupt = new PiPackageCatalog(options);
  await corrupt.load(undefined);
  expect(corrupt.merge(undefined)).toBeUndefined();
});
