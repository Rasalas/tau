import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { isRecord } from "../shared/records.js";
import { catalogBytes, catalogText } from "./catalog-text.js";
import { parseModelCatalog, type ModelCatalog, type ModelCatalogEntry } from "./model-catalog.js";
import { additions, readProviderData, verifyPackage, PACKAGE_PAGE, PROVIDERS, REGISTRY, type PiPackage } from "./pi-release-data.js";
import { readPersistedJson, writePersistedJson } from "./persisted-json.js";

const MAX_ARCHIVE = 8_000_000;
const TTL = 6 * 60 * 60_000;
const paths = new Map<string, typeof PROVIDERS[number]>(PROVIDERS.map((id) => ["package/dist/providers/data/" + id + ".json", id]));
const compare = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/** No install or extraction. Only the exact JSON files for known built-in providers are read. */
export async function readPackageModels(metadata: PiPackage, bytes: Buffer): Promise<ModelCatalogEntry[]> {
  verifyPackage(metadata);
  if (bytes.length > MAX_ARCHIVE || "sha512-" + createHash("sha512").update(bytes).digest("base64") !== metadata.dist.integrity) {
    throw new Error("Pi package integrity mismatch");
  }
  const [{ Parser }, raw] = await Promise.all([import("tar"), promisify(gunzip)(bytes, { maxOutputLength: 48_000_000 })]);
  const files = new Map<string, string>();
  await new Promise<void>((resolve, reject) => {
    const parser = new Parser({
      strict: true,
      filter: (path) => paths.has(path),
      onReadEntry(entry) {
        if (entry.type !== "File" || entry.size > 8_000_000 || files.has(entry.path)) {
          parser.abort(new Error("Invalid Pi provider data file"));
          return;
        }
        const chunks: Buffer[] = [];
        entry.on("data", (chunk: Buffer) => chunks.push(chunk));
        entry.on("end", () => files.set(entry.path, Buffer.concat(chunks).toString("utf8")));
      },
    });
    parser.once("error", reject);
    parser.once("end", resolve);
    parser.end(raw);
  });
  // Upstream can retire an individual provider. A changed archive layout must
  // still leave the last verified catalog in place.
  if (!files.size) throw new Error("Missing Pi provider data");
  const models: ModelCatalogEntry[] = [];
  for (const [path, provider] of paths) {
    const text = files.get(path);
    if (text === undefined) continue;
    models.push(...additions(provider, getBuiltinModels(provider), readProviderData(text, provider), metadata.version));
  }
  return parseModelCatalog(JSON.stringify({ schema: 1, revision: 1, models })).models;
}

type Saved = {
  metadata: PiPackage;
  archive: string;
  checkedAt: number;
};

function decode(value: unknown): Saved | undefined {
  if (!isRecord(value) || !isRecord(value.metadata) || typeof value.archive !== "string" ||
      value.archive.length > 4 * Math.ceil(MAX_ARCHIVE / 3) || typeof value.checkedAt !== "number" || !Number.isSafeInteger(value.checkedAt)) return;
  return { metadata: value.metadata as unknown as PiPackage, archive: value.archive, checkedAt: value.checkedAt };
}

/** The published feed always wins. A newer verified package can fill holes while Pages is idle. */
export class PiPackageCatalog {
  private saved?: Saved;
  private rows: ModelCatalogEntry[] = [];
  private checked?: number;
  lastCheckFailed = false;
  get checkedAt() { return this.checked; }

  constructor(private readonly options: { file: string; log(label: string, detail?: string): void; now?(): number; fetch?: typeof fetch }) {}

  private covered(version: string, feed: ModelCatalog | undefined): boolean {
    return feed?.models.some(({ source }) => source?.startsWith(PACKAGE_PAGE) && compare(source.slice(PACKAGE_PAGE.length), version) >= 0) ?? false;
  }

  merge(feed: ModelCatalog | undefined): ModelCatalog | undefined {
    if (!this.saved || !this.rows.length || this.covered(this.saved.metadata.version, feed)) return feed;
    const listed = new Set(feed?.models.map((m) => m.provider + "/" + m.id));
    const extra = this.rows.filter((m) => !listed.has(m.provider + "/" + m.id));
    return extra.length ? { schema: 1, revision: feed?.revision ?? 1, models: [...(feed?.models ?? []), ...extra] } : feed;
  }

  async load(feed: ModelCatalog | undefined): Promise<void> {
    try {
      const file = await readPersistedJson(this.options.file, { expectedVersion: 1, decode });
      if (!file || this.covered(file.data.metadata.version, feed)) return;
      const saved = file.data;
      this.rows = await readPackageModels(saved.metadata, Buffer.from(saved.archive, "base64"));
      this.saved = saved;
      this.checked = saved.checkedAt;
    } catch (error) {
      this.options.log("pi-catalog.disk-refused", String(error));
    }
  }

  async refresh(feed: ModelCatalog | undefined, force: boolean): Promise<boolean> {
    const now = (this.options.now ?? Date.now)();
    if (!force && this.checked !== undefined && now >= this.checked && now - this.checked < TTL) return false;
    const request = (url: string) => (this.options.fetch ?? globalThis.fetch)(url, { signal: AbortSignal.timeout(10_000), redirect: "error", credentials: "omit" });
    try {
      const raw: PiPackage = JSON.parse(await catalogText(await request(REGISTRY + "/latest"), 1_000_000));
      verifyPackage(raw);
      const { name, version, dist: { integrity, signatures } } = raw;
      if (this.saved && compare(version, this.saved.metadata.version) < 0) throw new Error("Older Pi package");
      let changed = false;
      if (this.saved?.metadata.version === version) {
        if (this.saved.metadata.dist.integrity !== integrity) throw new Error("Pi package changed without a new version");
        this.saved.checkedAt = now;
      } else if (!this.covered(version, feed)) {
        const metadata = { name, version, dist: { integrity, signatures } };
        const bytes = await catalogBytes(await request(REGISTRY + "/-/pi-ai-" + version + ".tgz"), MAX_ARCHIVE);
        this.rows = await readPackageModels(metadata, bytes);
        this.saved = { metadata, archive: bytes.toString("base64"), checkedAt: now };
        changed = true;
      }
      this.checked = now;
      this.lastCheckFailed = false;
      if (this.saved && this.saved.checkedAt === now) {
        await writePersistedJson(this.options.file, 1, this.saved, { compact: true }).catch((error: unknown) => this.options.log("pi-catalog.write-failed", String(error)));
      }
      return changed;
    } catch (error) {
      this.lastCheckFailed = true;
      this.options.log("pi-catalog.kept", String(error));
      return false;
    }
  }
}
