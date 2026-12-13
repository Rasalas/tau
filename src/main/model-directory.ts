import type { UiModel } from "../shared/contracts.js";
import { modelDate } from "../shared/model-date.js";
import { readModelPrice } from "../shared/model-prices.js";
import { isRecord } from "../shared/records.js";
import { catalogText } from "./catalog-text.js";
import { openCodeCatalogSubset, releaseDates, releaseDateKey } from "./opencode-catalog.js";
import { readPersistedJson, writePersistedJson } from "./persisted-json.js";

const URL = "https://models.dev/api.json";
const MAX_BYTES = 24 * 1024 * 1024;
const TTL = 6 * 60 * 60_000;
const SOURCES = ["openai", "anthropic", "google", "xai", "mistral", "moonshotai", "deepseek", "zai", "minimax", "opencode", "opencode-go", "openrouter", "github-copilot"];
const ALIAS = new Map([["openai-codex", "openai"], ["google-vertex", "google"]]);
const VERSION = 1;

export type ModelDetails = Pick<UiModel, "name" | "releasedAt" | "deprecated" | "contextWindow" | "maxOutput" | "images" | "reasoning" | "price">;
interface Snapshot {
  dates: Map<string, string>;
  details: Map<string, ModelDetails>;
  openCode: unknown;
}
type Saved = {
  dates: Record<string, string>;
  providers: Record<string, unknown>;
  checkedAt: number;
  etag?: string;
};

const safe = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= 180 && !/\p{C}/u.test(value);
const count = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 100_000_000;

/** Project the public dataset down to display facts and the two existing OpenCode catalogs. */
function project(raw: unknown, checkedAt: number, etag?: string): Saved {
  if (!isRecord(raw)) throw new Error("Missing model directory");
  const dates = Object.fromEntries(releaseDates(raw));
  const providers: Record<string, unknown> = {};
  for (const id of SOURCES) {
    const provider = raw[id];
    if (!isRecord(provider) || !isRecord(provider.models)) continue;
    const models: Record<string, unknown> = Object.create(null);
    for (const [key, entry] of Object.entries(provider.models)) {
      if (!safe(key) || !isRecord(entry) || !safe(entry.name)) continue;
      const limit = isRecord(entry.limit) ? entry.limit : {};
      const cost = isRecord(entry.cost) ? entry.cost : {};
      const modalities = isRecord(entry.modalities) ? entry.modalities : {};
      const input = Array.isArray(modalities.input) ? modalities.input.filter((kind) => kind === "image" || kind === "text") : undefined;
      const sdk = isRecord(entry.provider) ? entry.provider.npm : undefined;
      models[key] = {
        name: entry.name.trim(),
        ...(entry.status === "deprecated" ? { status: "deprecated" } : {}),
        ...(entry.tool_call === true ? { tool_call: true } : {}),
        ...(typeof entry.reasoning === "boolean" ? { reasoning: entry.reasoning } : {}),
        ...(typeof entry.attachment === "boolean" ? { attachment: entry.attachment } : {}),
        ...(input ? { modalities: { input } } : {}),
        ...(safe(sdk) ? { provider: { npm: sdk } } : {}),
        release_date: modelDate(entry.release_date),
        limit: { context: count(limit.context) ? limit.context : undefined, output: count(limit.output) ? limit.output : undefined },
        cost: Object.fromEntries(Object.entries(cost).filter(([field, value]) => ["input", "output", "cache_read", "cache_write"].includes(field) && typeof value === "number" && value >= 0 && value <= 100_000)),
      };
    }
    if (Object.keys(models).length) providers[id] = { models, ...(safe(provider.npm) ? { npm: provider.npm } : {}) };
  }
  if (!Object.keys(providers).length) throw new Error("No recognized model data");
  return { dates, providers, checkedAt, ...(safe(etag) ? { etag } : {}) };
}

function snapshot(saved: Saved): Snapshot {
  const details = new Map<string, ModelDetails>();
  for (const [provider, data] of Object.entries(saved.providers)) {
    if (!isRecord(data) || !isRecord(data.models)) continue;
    for (const [id, model] of Object.entries(data.models)) {
      if (!isRecord(model) || !safe(model.name)) continue;
      const limit = isRecord(model.limit) ? model.limit : {};
      const cost = isRecord(model.cost) ? model.cost : {};
      const price = readModelPrice({ input: cost.input, output: cost.output, cacheRead: cost.cache_read, cacheWrite: cost.cache_write });
      const input = isRecord(model.modalities) ? model.modalities.input : undefined;
      details.set(provider + "/" + id, {
        name: model.name,
        ...(model.status === "deprecated" ? { deprecated: true } : {}),
        ...(modelDate(model.release_date) ? { releasedAt: modelDate(model.release_date) } : {}),
        ...(count(limit.context) ? { contextWindow: limit.context } : {}),
        ...(count(limit.output) ? { maxOutput: limit.output } : {}),
        ...(Array.isArray(input) ? { images: input.includes("image") } : {}),
        ...(typeof model.reasoning === "boolean" ? { reasoning: model.reasoning } : {}),
        ...(price && (price.input || price.output) ? { price } : {}),
      });
    }
  }
  return { dates: new Map(Object.entries(saved.dates)), details, openCode: openCodeCatalogSubset(saved.providers, ["opencode", "opencode-go"]) };
}

function decode(value: unknown): Saved | undefined {
  if (!isRecord(value) || !isRecord(value.dates) || !countTime(value.checkedAt)) return undefined;
  try {
    const data = project(value.providers, value.checkedAt, safe(value.etag) ? value.etag : undefined);
    for (const [key, date] of Object.entries(value.dates)) {
      if (safe(key) && key !== "__proto__" && modelDate(date) && typeof date === "string") data.dates[key] = date;
    }
    return data;
  } catch { return undefined; }
}

function countTime(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** One host-wide cache. Native runtime lists always decide which models can be selected. */
export class ModelDirectory {
  private saved?: Saved;
  private current?: Snapshot;
  private loaded?: Promise<void>;
  private pending?: Promise<boolean>;

  constructor(private readonly options: { file?: string; fetch?: typeof fetch; now?(): number; log?(label: string, value: string): void } = {}) {}

  private failed = false;
  get lastCheckFailed(): boolean { return this.failed; }
  get checkedAt(): number | undefined { return this.saved?.checkedAt; }

  get openCode(): unknown { return this.current?.openCode; }
  releasedAt(id: string): string | undefined { return this.current?.dates.get(releaseDateKey(id)); }
  lookup(provider: string, id: string): ModelDetails | undefined {
    const source = ALIAS.get(provider) ?? provider;
    return this.current?.details.get(source + "/" + id) ?? this.current?.details.get(source + "/" + releaseDateKey(id));
  }

  load(): Promise<void> {
    const file = this.options.file;
    return this.loaded ??= !file ? Promise.resolve() : readPersistedJson(file, { expectedVersion: VERSION, decode }).then((read) => {
      if (!read) return;
      this.saved = read.data;
      this.current = snapshot(read.data);
    }, () => undefined);
  }

  refresh(force = false): Promise<boolean> {
    return this.pending ??= this.update(force).finally(() => { this.pending = undefined; });
  }

  private async update(force: boolean): Promise<boolean> {
    await this.load();
    const now = (this.options.now ?? Date.now)();
    const old = this.saved;
    if (!force && old && now >= old.checkedAt && now - old.checkedAt < TTL) return false;
    try {
      const response = await (this.options.fetch ?? globalThis.fetch)(URL, {
        signal: AbortSignal.timeout(10_000), redirect: "error",
        headers: old?.etag ? { "If-None-Match": old.etag } : {},
      });
      const next = response.status === 304 && old ? { ...old, checkedAt: now }
        : project(JSON.parse(await catalogText(response, MAX_BYTES)), now, response.headers.get("etag") ?? undefined);
      if (old && Object.keys(old.providers).some((provider) => !(provider in next.providers))) throw new Error("Incomplete model directory");
      const changed = !old || (response.status !== 304 && (JSON.stringify(old.dates) !== JSON.stringify(next.dates) || JSON.stringify(old.providers) !== JSON.stringify(next.providers)));
      this.failed = false;
      this.saved = next;
      if (changed) this.current = snapshot(next);
      if (this.options.file) await writePersistedJson(this.options.file, VERSION, next).catch(() => undefined);
      return changed;
    } catch (error) {
      this.failed = true;
      this.options.log?.("model-directory.kept", error instanceof Error ? error.message : String(error));
      return false;
    }
  }
}
