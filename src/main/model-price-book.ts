import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { UiModel, UiModelBilling, UiModelPrice } from "../shared/contracts.js";
import type { ModelDetails } from "./model-directory.js";
import { priceIds } from "../shared/model-prices.js";
import type { HostCatalogModel, HostRuntimeNewThreadCatalog } from "./host-extensions.js";

/** What Pi's model data says of a model, as far as a catalog shows it. */
export interface PiModelData {
  readonly provider: string;
  readonly id: string;
  readonly name?: string;
  readonly baseUrl?: string;
  readonly reasoning?: boolean;
  readonly thinkingLevelMap?: Readonly<Record<string, string | null>>;
  readonly input?: readonly string[];
  readonly cost?: { readonly input: number; readonly output: number; readonly cacheRead?: number; readonly cacheWrite?: number };
  readonly contextWindow?: number;
  readonly maxTokens?: number;
}

type ModelFacts = Pick<UiModel, "price" | "contextWindow" | "maxOutput" | "images" | "reasoning" | "releasedAt">;

const LOCAL_URL = /^https?:\/\/(?:localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:\/|$)/iu;

/** A price of zero is Pi's "unknown or free", never a price to show. */
function priceOf(cost: PiModelData["cost"]): UiModelPrice | undefined {
  if (!cost || !(cost.input > 0 || cost.output > 0)) return undefined;
  return {
    input: cost.input,
    output: cost.output,
    ...(cost.cacheRead ? { cacheRead: cost.cacheRead } : {}),
    ...(cost.cacheWrite ? { cacheWrite: cost.cacheWrite } : {}),
  };
}

function factsOf(model: PiModelData): ModelFacts {
  const price = priceOf(model.cost);
  return {
    ...(price ? { price } : {}),
    ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
    ...(model.maxTokens ? { maxOutput: model.maxTokens } : {}),
    ...(model.input ? { images: model.input.includes("image") } : {}),
    ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
  };
}

/** Pi's model data as a reference for every runtime's catalog. */
export class ModelPriceBook {
  constructor(
    private readonly models: () => readonly PiModelData[],
    /** When a model came out, by id; models.dev's dates. */
    private readonly releaseDate: (id: string) => string | undefined = () => undefined,
    private readonly details: (provider: string, id: string) => ModelDetails | undefined = () => undefined,
  ) {}

  private byId?: Map<string, PiModelData[]>;

  /** One read of Pi per synchronous catalog or pricing pass. The next pass sees live changes. */
  private rows(): Map<string, PiModelData[]> {
    if (this.byId) return this.byId;
    const index = new Map<string, PiModelData[]>();
    for (const model of this.models()) {
      const row = index.get(model.id);
      if (row) row.push(model);
      else index.set(model.id, [model]);
    }
    this.byId = index;
    queueMicrotask(() => { this.byId = undefined; });
    return index;
  }

  releasedAt(id: string): string | undefined {
    for (const candidate of priceIds(id)) {
      const date = this.releaseDate(candidate);
      if (date) return date;
    }
    return undefined;
  }

  /**
   * The facts Pi has for a model: the same provider's entry first, the price
   * of any provider that sells the same id when that entry has none. A
   * subscription's model costs what the API sells it for.
   */
  lookup(provider: string, id: string): ModelFacts | undefined {
    const index = this.rows();
    const ids = priceIds(id);
    const pick = (test: (model: PiModelData) => boolean) => {
      for (const candidate of ids) {
        const found = index.get(candidate)?.find(test);
        if (found) return found;
      }
      return undefined;
    };
    const own = pick((model) => model.provider === provider);
    const priced = own && priceOf(own.cost) ? own : pick((model) => priceOf(model.cost) !== undefined);
    const base = own ?? priced;
    const releasedAt = this.releasedAt(id);
    if (!base) return releasedAt ? { releasedAt } : undefined;
    const price = priced ? priceOf(priced.cost) : undefined;
    return { ...factsOf(base), ...(price ? { price } : {}), ...(releasedAt ? { releasedAt } : {}) };
  }

  /** The model with what its backend left out filled in; `apiModelId` stays behind. */
  enrich(model: HostCatalogModel): UiModel {
    const { apiModelId, ...named } = model;
    const id = apiModelId ?? model.id;
    const facts = this.lookup(model.provider, id);
    const detail = this.details(model.provider, id);
    const name = detail && (!named.name || named.name === id || named.name === model.id) ? detail.name : named.name;
    return { ...detail, ...facts, ...(detail?.releasedAt ? { releasedAt: detail.releasedAt } : {}), ...named, name };
  }

  /** Pi supplies its own prices and capabilities. Public data only fills display metadata. */
  describe(entry: UiModel): UiModel {
    const details = this.details(entry.provider, entry.id);
    const releasedAt = details?.releasedAt ?? this.releasedAt(entry.id);
    return {
      ...entry,
      ...(details && entry.name === entry.id ? { name: details.name } : {}),
      ...(releasedAt ? { releasedAt } : {}),
      ...(details?.deprecated ? { deprecated: true } : {}),
    };
  }
}

/** Pi's own offering: its subscription login, a model on this machine, one without a price, or an API key. */
export function piBilling(model: PiModelData, subscription: boolean): UiModelBilling {
  if (subscription) return "subscription";
  if (model.baseUrl && LOCAL_URL.test(model.baseUrl)) return "local";
  return priceOf(model.cost) ? "api-key" : "free";
}

export interface PiCatalogInput {
  /** The models the user's configuration can reach. */
  available: readonly PiModelData[];
  /** True where Pi reaches the provider through its subscription login. */
  subscription(provider: string): boolean;
  /** What a new Pi thread runs on unasked. */
  defaultModel?: PiModelData;
  book: ModelPriceBook;
}

/** Pi's catalog before any thread exists; levels by `provider/id`, since an id recurs across providers. */
export function piNewThreadCatalog(input: PiCatalogInput): HostRuntimeNewThreadCatalog {
  const model = (entry: PiModelData): UiModel => {
    const subscription = input.subscription(entry.provider);
    // A subscription model Pi lists at no price still has its API price elsewhere in the book.
    const price = priceOf(entry.cost) ?? (subscription ? input.book.lookup(entry.provider, entry.id)?.price : undefined);
    return input.book.describe({
      provider: entry.provider,
      id: entry.id,
      name: entry.name ?? entry.id,
      ...(subscription ? { login: "subscription" as const } : {}),
      billing: piBilling(entry, subscription),
      ...factsOf(entry),
      ...(price ? { price } : {}),
    });
  };
  return {
    models: input.available.map(model),
    ...(input.defaultModel ? { model: model(input.defaultModel) } : {}),
    thinkingLevels: Object.fromEntries(input.available.map((entry) => [
      `${entry.provider}/${entry.id}`,
      getSupportedThinkingLevels(entry as Parameters<typeof getSupportedThinkingLevels>[0]),
    ])),
  };
}
