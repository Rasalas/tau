import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { access, chmod, lstat, mkdir, mkdtemp, open, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { AntigravityInstallEvent } from "./protocol.js";
import { MIN_AGY_VERSION, releaseAssetFor, supportsAgy, type ReleaseAsset, type ReleaseFile } from "./release.js";
import { extract } from "tar";
import { cliEnvironment } from "./profile.js";

/** A native Google CLI. The legacy ACP archive is never passed CLI subcommands. */
export interface AntigravityExecutable {
  executablePath: string;
  source: "override" | "managed" | "path";
  version: string;
}

export interface InstallRecord {
  releaseId: string;
  version: string;
  executable: ReleaseFile;
}

export class AntigravityNotInstalledError extends Error {
  readonly name = "AntigravityNotInstalledError";
}

const RELEASE_ID = /^[a-f0-9]{64}$/u;
const RECORD_FILE = ".install-complete.json";
const ACTIVE_FILE = "active.json";
const SPARE_BYTES = 256 * 1024 * 1024;
const PROGRESS_INTERVAL_MS = 250;

export function managedDirectory(stateDir: string, platform: string, arch: string): string {
  return join(stateDir, "tools", "antigravity-acp", `${platform}-${arch}`);
}

const run = promisify(execFile);

// The picker, the settings card and new threads all ask for the same program.
// Share its version probe until the executable changes, including while it runs.
const probes = new Map<string, { stamp: string; version: Promise<string> }>();

async function cli(path: string, platform: string, source: "override" | "path"): Promise<AntigravityExecutable> {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile() || (platform !== "win32" && !await access(path, constants.X_OK).then(() => true, () => false))) {
    throw new AntigravityNotInstalledError(`The Antigravity CLI "${path}" is missing or not executable.`);
  }
  const stamp = `${info.ino}:${info.size}:${info.mtimeMs}`;
  let probe = probes.get(path);
  if (probe?.stamp !== stamp) {
    const version = run(path, ["--version"], {
      cwd: dirname(path), timeout: 4_000, maxBuffer: 8_192, windowsHide: true,
      env: cliEnvironment(process.env), killSignal: "SIGKILL",
    }).then(({ stdout }) => stdout.trim().replace(/^v/u, ""));
    probe = { stamp, version };
    if (probes.size >= 16) probes.clear();
    probes.set(path, probe);
  }
  const version = await probe.version.catch(() => {
    if (probes.get(path) === probe) probes.delete(path);
    return "";
  });
  if (!supportsAgy(version)) {
    const found = /^\d+\.\d+\.\d+$/u.test(version) ? `Found agy ${version}. ` : "";
    throw new AntigravityNotInstalledError(`${found}Antigravity needs agy ${MIN_AGY_VERSION} or newer. Update agy or install Tau's copy.`);
  }
  return { executablePath: path, version, source };
}

async function completedRelease(managed: string, releaseId: string, platform: string): Promise<AntigravityExecutable | undefined> {
  if (!RELEASE_ID.test(releaseId)) return undefined;
  const directory = join(managed, "versions", releaseId);
  try {
    const record = JSON.parse(await readFile(join(directory, RECORD_FILE), "utf8")) as InstallRecord;
    const name = platform === "win32" ? "agy.exe" : "antigravity";
    if (record.releaseId !== releaseId || record.executable.name !== name || !supportsAgy(record.version)) return undefined;
    const executablePath = join(directory, name);
    const info = await lstat(executablePath);
    if (!info.isFile() || info.size === 0 || info.size !== record.executable.bytes) return undefined;
    if (platform !== "win32") await access(executablePath, constants.X_OK);
    return { executablePath, source: "managed", version: record.version };
  } catch {
    return undefined;
  }
}

export interface ResolveOptions {
  /** `TAU_ANTIGRAVITY_ACP_COMMAND`: a path, or a command name looked up on the PATH. */
  override?: string;
  stateDir: string;
  platform: string;
  arch: string;
  findCommand(name: string): string | undefined;
}

export async function resolveAntigravity(options: ResolveOptions): Promise<AntigravityExecutable> {
  const { platform } = options;
  const override = options.override?.trim();
  if (override) {
    const path = isAbsolute(override) || override.includes("/") || override.includes("\\") ? resolve(override) : options.findCommand(override);
    if (!path) throw new AntigravityNotInstalledError(`The Antigravity CLI "${override}" is missing or not executable.`);
    return cli(path, platform, "override");
  }
  const path = options.findCommand("agy");
  let problem: unknown;
  if (path) {
    try { return await cli(path, platform, "path"); } catch (error) { problem = error; }
  }
  const managed = managedDirectory(options.stateDir, platform, options.arch);
  const active = await readFile(join(managed, ACTIVE_FILE), "utf8").then((raw) => JSON.parse(raw) as InstallRecord).catch(() => undefined);
  if (typeof active?.releaseId === "string") {
    const found = await completedRelease(managed, active.releaseId, platform);
    if (found) return found;
    throw new AntigravityNotInstalledError("Install the new Antigravity CLI in Settings → Runtimes. Sign in again to continue your threads.");
  }
  if (problem) throw problem;
  throw new AntigravityNotInstalledError(releaseAssetFor(platform, options.arch)
    ? "Antigravity is not installed. Install Google's CLI here or choose an agy executable below."
    : `Google does not publish an Antigravity runtime for ${platform}-${options.arch}.`);
}

export interface InstallOptions {
  stateDir: string;
  platform: string;
  arch: string;
  /** The release to install; the table's row for this platform otherwise (tests pass their own). */
  asset?: ReleaseAsset;
  fetch?: typeof fetch;
  onProgress?(event: AntigravityInstallEvent): void;
  signal?: AbortSignal;
  /** Runs the new CLI before it is activated; a throw discards it. */
  validate?(executable: AntigravityExecutable): Promise<void>;
  now?(): number;
}

async function freeBytes(directory: string): Promise<number | undefined> {
  try {
    const info = await statfs(directory);
    return Number(info.bavail) * Number(info.bsize);
  } catch {
    return undefined;
  }
}

/** Downloads, verifies, extracts and activates the pinned release; an existing verified copy is reused. */
export async function installAntigravity(options: InstallOptions): Promise<AntigravityExecutable> {
  const { platform, arch } = options;
  const asset = options.asset ?? releaseAssetFor(platform, arch);
  if (!asset) throw new AntigravityNotInstalledError(`Google does not publish an Antigravity runtime for ${platform}-${arch}.`);
  const managed = managedDirectory(options.stateDir, platform, arch);
  const versions = join(managed, "versions");
  await mkdir(versions, { recursive: true, mode: 0o700 });
  const existing = await completedRelease(managed, asset.sha256, platform);
  if (existing && existing.version === asset.version) {
    await activate(managed, asset.sha256);
    options.onProgress?.({ phase: "installed", message: `Antigravity ${asset.version} is installed.` });
    return existing;
  }
  const free = await freeBytes(versions);
  const needed = asset.archiveBytes + asset.executable.bytes + SPARE_BYTES;
  if (free !== undefined && free < needed) throw new Error(`Antigravity needs at least ${Math.ceil(needed / (1024 * 1024))} MiB of free space to install.`);
  const staging = await mkdtemp(join(versions, ".install-"));
  try {
    const archive = join(staging, "download");
    await download(asset, archive, options);
    options.onProgress?.({ phase: "extracting", downloadedBytes: asset.archiveBytes, totalBytes: asset.archiveBytes });
    const runtime = join(staging, "runtime");
    await mkdir(runtime, { mode: 0o700 });
    const executablePath = join(runtime, asset.executable.name);
    if (platform === "win32") {
      await rename(archive, executablePath);
    } else {
      await extractCli(asset, archive, runtime);
      await chmod(executablePath, 0o755);
    }
    options.signal?.throwIfAborted();
    options.onProgress?.({ phase: "verifying" });
    const candidate: AntigravityExecutable = { executablePath, source: "managed", version: asset.version };
    await options.validate?.(candidate);
    const record: InstallRecord = { releaseId: asset.sha256, version: asset.version, executable: asset.executable };
    await writeFile(join(runtime, RECORD_FILE), `${JSON.stringify(record)}\n`, { flag: "wx", mode: 0o600 });
    const final = join(versions, asset.sha256);
    try {
      await rename(runtime, final);
    } catch {
      // Another install of the same release finished first; keep theirs if it is complete.
      if (!await completedRelease(managed, asset.sha256, platform)) throw new Error("The Antigravity release could not be placed; the previous release is unchanged.");
    }
    await activate(managed, asset.sha256);
    const installed = await completedRelease(managed, asset.sha256, platform);
    if (!installed) throw new Error("The Antigravity release was placed but does not read back as complete.");
    options.onProgress?.({ phase: "installed", message: `Antigravity ${asset.version} is installed.` });
    return installed;
  } catch (error) {
    options.onProgress?.({ phase: "failed", message: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Streams the archive to disk while hashing; size and hash must match the release row exactly. */
async function download(asset: ReleaseAsset, destination: string, options: InstallOptions): Promise<void> {
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const response = await fetchImpl(asset.url, { signal: AbortSignal.any([AbortSignal.timeout(600_000), ...(options.signal ? [options.signal] : [])]), redirect: "error" });
  if (!response.ok || !response.body) throw new Error(`Downloading Antigravity failed: HTTP ${response.status}.`);
  const hash = createHash("sha256");
  const handle = await open(destination, "wx", 0o600);
  let downloaded = 0;
  let lastReport = now();
  options.onProgress?.({ phase: "downloading", downloadedBytes: 0, totalBytes: asset.archiveBytes });
  try {
    const reader = response.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      downloaded += value.byteLength;
      if (downloaded > asset.archiveBytes) throw new Error("The Antigravity download is larger than the pinned release. Nothing was installed.");
      hash.update(value);
      await handle.writeFile(value);
      if (now() - lastReport >= PROGRESS_INTERVAL_MS) {
        lastReport = now();
        options.onProgress?.({ phase: "downloading", downloadedBytes: downloaded, totalBytes: asset.archiveBytes });
      }
    }
  } finally {
    await handle.close();
  }
  if (downloaded !== asset.archiveBytes || hash.digest("hex") !== asset.sha256) {
    throw new Error("The Antigravity download failed its size or SHA-256 check. Nothing was installed.");
  }
}

/** Only Google's single flat executable can reach the staging directory. */
async function extractCli(asset: ReleaseAsset, archive: string, runtime: string): Promise<void> {
  let files = 0;
  let invalid = false;
  await extract({
    file: archive, cwd: runtime, strict: true, preserveOwner: false,
    filter: (path, entry) => {
      if (++files !== 1 || path !== asset.executable.name || !("type" in entry) || entry.type !== "File" || entry.size !== asset.executable.bytes) {
        invalid = true;
        return false;
      }
      return true;
    },
  });
  if (invalid || files !== 1) throw new Error("The Antigravity archive contains an unexpected, unsafe or incorrectly sized entry.");
}

/** The pointer commits the install: written beside `versions/` and renamed into place. */
async function activate(managed: string, releaseId: string): Promise<void> {
  const temporary = join(managed, `.active-${randomUUID()}.json`);
  await writeFile(temporary, `${JSON.stringify({ releaseId })}\n`, { flag: "wx", mode: 0o600 });
  await rename(temporary, join(managed, ACTIVE_FILE));
}
