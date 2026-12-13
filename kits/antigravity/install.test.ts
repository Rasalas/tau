import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installAntigravity, managedDirectory, resolveAntigravity } from "./install.js";
import type { ReleaseAsset } from "./release.js";
import { create } from "tar";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });

async function scratch(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "tau-agy-"));
  directories.push(directory);
  return directory;
}

const server = Buffer.from("#!/bin/sh\necho server\n");
async function pack(...names: string[]) {
  const cwd = await scratch();
  const file = join(cwd, "test.tar.gz");
  for (const name of names) await writeFile(join(cwd, name), server);
  await create({ cwd, file, gzip: true }, names);
  return readFile(file);
}

function release(archive: Buffer, overrides: Partial<ReleaseAsset> = {}): ReleaseAsset {
  return {
    key: "darwin-arm64",
    version: "1.5.29",
    url: "https://dl.example.invalid/agy.tar.gz",
    sha256: createHash("sha256").update(archive).digest("hex"),
    archiveBytes: archive.length,
    executable: { name: "antigravity", bytes: server.length },
    ...overrides,
  };
}

function fetchServing(archive: Buffer): typeof fetch {
  return vi.fn(async () => new Response(new Blob([new Uint8Array(archive)]).stream(), { status: 200 })) as unknown as typeof fetch;
}

describe("Antigravity installation", () => {
  it("downloads, verifies, extracts and activates the pinned release, then resolves it as managed", async () => {
    const stateDir = await scratch();
    const archive = await pack("antigravity");
    const asset = release(archive);
    const phases: string[] = [];
    const validate = vi.fn(async () => undefined);
    const installed = await installAntigravity({ stateDir, platform: "darwin", arch: "arm64", asset, fetch: fetchServing(archive), onProgress: (event) => phases.push(event.phase), validate });
    expect(installed.source).toBe("managed");
    expect(installed.version).toBe("1.5.29");
    expect(validate).toHaveBeenCalledTimes(1);
    expect(phases).toEqual(["downloading", "extracting", "verifying", "installed"]);
    const managed = managedDirectory(stateDir, "darwin", "arm64");
    expect(JSON.parse(await readFile(join(managed, "active.json"), "utf8"))).toEqual({ releaseId: asset.sha256 });
    expect((await readFile(installed.executablePath)).equals(server)).toBe(true);

    const resolved = await resolveAntigravity({ stateDir, platform: "darwin", arch: "arm64", findCommand: () => undefined });
    expect(resolved).toEqual(installed);
    // A second install of the same release reuses the verified copy without fetching.
    const again = await installAntigravity({ stateDir, platform: "darwin", arch: "arm64", asset, fetch: vi.fn(async () => { throw new Error("no network"); }) as unknown as typeof fetch });
    expect(again.executablePath).toBe(installed.executablePath);
  });

  it("rejects a download whose hash or size differs, and an archive with the wrong members", async () => {
    const stateDir = await scratch();
    const archive = await pack("antigravity");
    await expect(installAntigravity({ stateDir, platform: "darwin", arch: "arm64", asset: release(archive, { sha256: "0".repeat(64) }), fetch: fetchServing(archive) }))
      .rejects.toThrow(/size or SHA-256/u);
    const extra = await pack("antigravity", "extra");
    await expect(installAntigravity({ stateDir, platform: "darwin", arch: "arm64", asset: release(extra), fetch: fetchServing(extra) }))
      .rejects.toThrow(/unexpected, unsafe/u);
    const renamed = await pack("other");
    await expect(installAntigravity({ stateDir, platform: "darwin", arch: "arm64", asset: release(renamed), fetch: fetchServing(renamed) }))
      .rejects.toThrow(/unexpected, unsafe/u);
    await expect(resolveAntigravity({ stateDir, platform: "darwin", arch: "arm64", findCommand: () => undefined })).rejects.toThrow(/not installed/u);
  });

  it("verifies the raw Windows binary and adds no shell wrapper", async () => {
    const stateDir = await scratch();
    const asset = release(server, { executable: { name: "agy.exe", bytes: server.length } });
    const installed = await installAntigravity({ stateDir, platform: "win32", arch: "arm64", asset, fetch: fetchServing(server) });
    expect(await readFile(installed.executablePath)).toEqual(server);
  });

  it("shares version checks, prefers compatible PATH installs and never falls back from an explicit override", async () => {
    const stateDir = await scratch();
    const executable = join(stateDir, "agy");
    const archive = await pack("antigravity");
    const options = { stateDir, platform: "darwin", arch: "arm64", findCommand: (name: string) => name === "agy" ? executable : undefined };
    await writeFile(executable, "#!/bin/sh\necho 1.4.9\n", { mode: 0o755 });
    await expect(resolveAntigravity(options)).rejects.toThrow("1.5.22");
    await installAntigravity({ ...options, asset: release(archive), fetch: fetchServing(archive) });
    expect((await resolveAntigravity(options)).source).toBe("managed");
    await expect(resolveAntigravity({ ...options, override: "agy" })).rejects.toThrow("1.4.9");
    await writeFile(executable, '#!/bin/sh\n[ "$1" = "--version" ] || exit 1\necho probe >> count\necho 1.5.22\n');
    const probes = await Promise.all(Array.from({ length: 10 }, () => resolveAntigravity(options)));
    expect(probes.every((entry) => entry.source === "path")).toBe(true);
    expect(await readFile(join(stateDir, "count"), "utf8")).toBe("probe\n");
    expect(await resolveAntigravity({ ...options, override: executable })).toMatchObject({ source: "override", version: "1.5.22" });
  });
});
