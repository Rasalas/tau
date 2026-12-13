// Also loaded by the no-install Pages discovery job using Node's type stripping.
// Parse only package data. No provider code, endpoints or headers cross this boundary.
import { verify } from "node:crypto";
import type { ModelCatalogEntry, ModelCatalogPrice } from "./model-catalog.js";

const NAME = "@earendil-works/pi-ai";
export const BASELINE = "1.1.0";
export const REGISTRY = "https://registry.npmjs.org/@earendil-works/pi-ai";
export const PACKAGE_PAGE = "https://www.npmjs.com/package/" + NAME + "/v/";
// Pinned registry signing key from https://registry.npmjs.org/-/npm/v1/keys.
const NPM_KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEY6Ya7W++7aUPzvMTrezH6Ycx3c+HOKYCcNGybJZSCJq/fd7Qa8uuAKtdIkUQtQiEKERhAmE5lMMJhP8OkDOa2g==";
export const PROVIDERS = [
  "openai", "openai-codex", "anthropic", "google", "google-vertex", "xai", "mistral", "deepseek", "groq",
  "moonshotai", "minimax", "zai", "xiaomi", "openrouter", "together", "fireworks", "baseten", "nvidia",
  "vercel-ai-gateway", "cerebras", "meta", "huggingface", "amazon-bedrock",
] as const;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,127}$/u;
const LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"];
const integer = (n: number) => Number.isInteger(n) && n > 0 && n <= 100_000_000;
const amount = (n: number | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 10_000;

export interface PiPackage {
  name: string;
  version: string;
  dist: { integrity: string; signatures: { sig: string }[] };
}
type Template = { id: string; provider: string; api: string; type?: string; baseUrl: string; reasoning: boolean };
type Entry = Template & {
  name: string; status?: string; deprecated?: boolean; input: string[];
  contextWindow: number; maxTokens: number; cost: ModelCatalogPrice;
  thinkingLevelMap?: Record<string, string | null>;
};

export function verifyPackage(metadata: PiPackage) {
  const { name, version, dist } = metadata;
  if (name !== NAME || typeof version !== "string" || !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/u.test(version) ||
      version.localeCompare(BASELINE, "en", { numeric: true }) < 0 ||
      typeof dist?.integrity !== "string" || !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(dist?.integrity)) throw new Error("Unexpected Pi release metadata");
  const signed = Buffer.from(NAME + "@" + version + ":" + dist.integrity);
  const key = { key: Buffer.from(NPM_KEY, "base64"), type: "spki", format: "der" } as const;
  if (!Array.isArray(dist.signatures) || dist.signatures.length > 16 || !dist.signatures.some((item) =>
    typeof item?.sig === "string" && item.sig.length <= 512 && verify("sha256", signed, key, Buffer.from(item.sig, "base64")))) {
    throw new Error("Pi release is missing a trusted npm registry signature");
  }
}

export function readProviderData(raw: string, provider: string): Entry[] {
  const result: Entry[] = [];
  for (const [api, entries] of Object.entries(JSON.parse(raw) as Record<string, Record<string, Entry>>)) {
    for (const [key, entry] of Object.entries(entries)) {
      if (key === "chat:" + entry.id && entry.api === api && entry.type === "chat" && entry.provider === provider) result.push(entry);
    }
  }
  if (!result.length) throw new Error("No recognized Pi chat data for " + provider);
  return result;
}

function similarity(id: string, template: Template) {
  let i = 0;
  while (i < id.length && id[i] === template.id[i]) i++;
  // Prefer the same series (e.g. Astra) over a different series sharing the first digits.
  const series = id.split("-").at(-1)!;
  return i + (series.length > 2 && template.id.endsWith("-" + series) ? 16 : 0);
}

/** A local template fixes the provider, protocol, transport and endpoint for every added model. */
export function additions(provider: string, baseline: readonly Template[], current: readonly Entry[], version: string): ModelCatalogEntry[] {
  const known = new Set(baseline.map((model) => model.id));
  const models: ModelCatalogEntry[] = [];
  for (const model of current) {
    const { id, name, input, reasoning, contextWindow, maxTokens, cost, thinkingLevelMap } = model;
    if (!PROVIDERS.some((key) => key === provider) || model.provider !== provider || model.type !== "chat" ||
        model.status === "deprecated" || model.deprecated === true || known.has(id) || typeof id !== "string" || !ID.test(id) ||
        id.includes("..") || typeof name !== "string" || !name.trim() || name.length > 120 || /\p{C}/u.test(name) ||
        typeof reasoning !== "boolean" || !Array.isArray(input) || !input.includes("text") ||
        !integer(contextWindow) || !integer(maxTokens) || !amount(cost?.input) || !amount(cost?.output)) continue;
    const templates = baseline.filter((base) => base.provider === provider && base.type === "chat" && base.api === model.api &&
      !/(?:computer-use|robotics|healthcare|cyber|realtime|audio|search-preview)/iu.test(base.id) &&
      base.baseUrl === model.baseUrl && base.reasoning === reasoning && ID.test(base.id));
    const like = templates.sort((a, b) => similarity(id, b) - similarity(id, a) || b.id.localeCompare(a.id, "en", { numeric: true }))[0]?.id;
    if (!like) continue;
    const levels = LEVELS.filter((level) => thinkingLevelMap?.[level] !== null &&
      (thinkingLevelMap?.[level] !== undefined || ["minimal", "low", "medium", "high"].includes(level)));
    const price: ModelCatalogPrice = { input: cost.input, output: cost.output };
    for (const key of ["cacheRead", "cacheWrite"] as const) if (amount(cost[key])) price[key] = cost[key];
    models.push({
      provider, id, name: name.trim(), like, contextWindow, maxOutput: maxTokens,
      input: input.includes("image") ? ["text", "image"] : ["text"], reasoning,
      ...(reasoning && thinkingLevelMap ? { thinkingLevels: levels } : {}),
      price, source: PACKAGE_PAGE + version,
    });
    known.add(id);
  }
  return models;
}
