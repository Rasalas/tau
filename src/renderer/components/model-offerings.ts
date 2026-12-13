import type { ThreadBackendKind, UiModel, UiModelPrice } from "../../shared/contracts";
import { modelKey } from "../../shared/model-preferences";
export { modelKey } from "../../shared/model-preferences";
import { DEFAULT_RUNTIME } from "../runtime-marks";

/**
 * An offering is one runtime's way to reach a model: the same GPT-5.6 Luna
 * over Pi's OpenAI login and over Codex is two offerings of one model. The
 * picker lists, searches, sorts and filters offerings; this module is the
 * logic without the DOM.
 */
export interface Offering {
  /** Unique across runtimes; see `offeringKey`. */
  key: string;
  runtime: ThreadBackendKind;
  runtimeLabel: string;
  model: UiModel;
  /** This runtime's custom display name; never sent to the runtime. */
  name?: string;
  /** The reasoning levels its runtime names for it, when it named any. */
  levels: readonly string[];
  favourite: boolean;
  hidden: boolean;
  legacy: boolean;
  isNew: boolean;
  /** Where the runtime lists it: its own catalog order, or the user's. */
  position: number;
  /** `model.price` is the user's own (`modelPrices`), not the catalog's. */
  customPrice?: boolean;
}

export type OfferingSort = "relevance" | "price" | "context" | "newest";
export type BillingFilter = "subscription" | "api" | "free";
export type CapabilityFilter = "images" | "reasoning";

export interface OfferingFilters {
  billing: ReadonlySet<BillingFilter>;
  capabilities: ReadonlySet<CapabilityFilter>;
}

export const NO_FILTERS: OfferingFilters = { billing: new Set(), capabilities: new Set() };

/** `provider/id` for Pi, whose keys predate other runtimes; `<runtime>:provider/id` otherwise. */
export function offeringKey(runtime: ThreadBackendKind | undefined, model: { provider: string; id: string }): string {
  const bare = modelKey(model);
  return (runtime ?? DEFAULT_RUNTIME) === DEFAULT_RUNTIME ? bare : `${runtime}:${bare}`;
}

/** Offerings of the same model share this: the id without a provider prefix, variant or date. */
export function modelFamily(model: { id: string }): string {
  return model.id.slice(model.id.lastIndexOf("/") + 1).replace(/\[[^\]]*\]$/u, "").replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/u, "").toLowerCase();
}

export function normalizeModelSearch(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[_\s]+/gu, " ").trim();
}

/** Lower is better; undefined when `token` is not in `field`. */
function scoreField(field: string, token: string, base: number): number | undefined {
  if (field === token) return base;
  const at = field.indexOf(token);
  if (at === 0) return base + 2;
  if (at > 0) return base + (/[\s\-./:()]/u.test(field[at - 1]!) ? 4 : 6);
  return token.length >= 3 && looselyContains(field, token) ? base + 100 : undefined;
}

/** `token`'s letters in order within a short stretch of `field` ("gpt56" in "gpt-5.6"), not scattered across it. */
function looselyContains(field: string, token: string): boolean {
  for (let start = field.indexOf(token[0]!); start >= 0; start = field.indexOf(token[0]!, start + 1)) {
    let at = start;
    for (const char of token.slice(1)) {
      at = field.indexOf(char, at + 1);
      if (at < 0) return false;
    }
    if (at - start < token.length + 3) return true;
  }
  return false;
}

/**
 * How well `offering` answers `query`, lower is better; undefined when some
 * word of the query is in none of its names. Every word must match; the name
 * counts before the id, the id before provider and runtime.
 */
export function searchScore(offering: Offering, query: string, providerName: (provider: string) => string = (provider) => provider): number | undefined {
  const tokens = normalizeModelSearch(query).split(" ");
  if (!tokens[0]) return 0;
  const providers = [
    providerName(offering.model.provider),
    offering.model.provider,
    offering.runtimeLabel,
    offering.runtime,
    offering.runtime === "antigravity" ? "agy" : "",
  ].map(normalizeModelSearch);
  const fields = [normalizeModelSearch(offering.model.name), normalizeModelSearch(offering.model.id), ...providers, normalizeModelSearch(offering.name ?? "")];
  // Treat an exact provider or runtime query equally for all of its models.
  if (providers.includes(tokens.join(" "))) return offering.favourite ? -24 : 0;
  let score = 0;
  for (const token of tokens) {
    const best = fields.reduce((minimum, field, index) => Math.min(minimum, scoreField(field, token, index * 10) ?? Infinity), Infinity);
    if (best === Infinity) return undefined;
    score += best;
  }
  return offering.favourite ? score - 24 : score;
}

/** Input and output per million tokens, the figure the price sort compares. */
export function priceValue(price: UiModelPrice | undefined): number | undefined {
  return price ? price.input + price.output : undefined;
}

/**
 * Subscription offerings come before every other one; within both groups the
 * API price decides, free and local count as nothing, an unknown price goes last.
 */
function priceRank(offering: Offering): [number, number] {
  const billing = billingOf(offering.model);
  const group = billing === "subscription" ? 0 : 1;
  const price = priceValue(offering.model.price);
  if (price !== undefined) return [group, price];
  return [group, billing === "free" ? 0 : Infinity];
}

function compareNames(a: Offering, b: Offering): number {
  return a.model.name.localeCompare(b.model.name) || a.runtimeLabel.localeCompare(b.runtimeLabel);
}

type ModelAge = Pick<UiModel, "releasedAt" | "availableSince">;

function newest(a: ModelAge, b: ModelAge): number {
  const x = a.releasedAt ?? "";
  const y = b.releasedAt ?? "";
  if (!x && !y) return (b.availableSince ?? 0) - (a.availableSince ?? 0);
  return x === y ? 0 : x < y ? 1 : -1;
}

/** A comparator for `sort`; `relevance` keeps the order it is given (a score or the catalog's). */
export function offeringComparator(sort: OfferingSort): (a: Offering, b: Offering) => number {
  switch (sort) {
    case "price":
      return (a, b) => {
        const [groupA, priceA] = priceRank(a);
        const [groupB, priceB] = priceRank(b);
        if (groupA !== groupB) return groupA - groupB;
        if (priceA !== priceB) return priceA < priceB ? -1 : 1;
        return compareNames(a, b);
      };
    case "context":
      return (a, b) => (b.model.contextWindow ?? -1) - (a.model.contextWindow ?? -1) || compareNames(a, b);
    case "newest":
      return (a, b) => newest(a.model, b.model) || compareNames(a, b);
    default:
      return () => 0;
  }
}

/** Billing reported by the runtime, including the older subscription-login field. */
export function modelBilling(model: UiModel): UiModel["billing"] {
  return model.billing ?? (model.login === "subscription" ? "subscription" : undefined);
}

export function billingOf(model: UiModel): BillingFilter | undefined {
  const billing = modelBilling(model);
  if (billing === "subscription") return "subscription";
  if (billing === "api-key") return "api";
  if (billing === "free" || billing === "local") return "free";
  return undefined;
}

export function passesFilters(offering: Offering, filters: OfferingFilters): boolean {
  if (filters.billing.size > 0) {
    const billing = billingOf(offering.model);
    if (!billing || !filters.billing.has(billing)) return false;
  }
  if (filters.capabilities.has("images") && offering.model.images !== true) return false;
  if (filters.capabilities.has("reasoning") && offering.model.reasoning !== true && offering.levels.length < 2) return false;
  return true;
}

export function filterCount(filters: OfferingFilters): number {
  return filters.billing.size + filters.capabilities.size;
}

/**
 * Search results across runtimes: the offerings that match, best first by
 * `sort` (by score when `relevance`). On a tie, prefer recent releases, then the runtime on hand
 * (`preferred`) goes first, then the order the runtime lists them in (newest first for most). `modelEntries` groups these into model rows.
 */
export function searchOfferings(
  offerings: readonly Offering[],
  query: string,
  sort: OfferingSort,
  providerName?: (provider: string) => string,
  preferred?: ThreadBackendKind,
): Offering[] {
  const scored = offerings.flatMap((offering) => {
    const score = searchScore(offering, query, providerName);
    return score === undefined ? [] : [{ offering, score }];
  });
  const compare = offeringComparator(sort);
  const home = (offering: Offering) => (offering.runtime === preferred ? 0 : 1);
  scored.sort((a, b) => (sort === "relevance" ? a.score - b.score : 0) || compare(a.offering, b.offering) || a.score - b.score
    || newest(a.offering.model, b.offering.model) || home(a.offering) - home(b.offering) || a.offering.position - b.offering.position || compareNames(a.offering, b.offering));
  return scored.map(({ offering }) => offering);
}

/** Browsing one runtime: its own order (the user's first), or `sort`'s. */
export function sortOfferings(offerings: readonly Offering[], sort: OfferingSort): Offering[] {
  const compare = offeringComparator(sort);
  return [...offerings].sort((a, b) => compare(a, b) || a.position - b.position);
}

/** A runtime's models in the order the user gave, then newest first, keeping catalog order on ties. */
export function orderedPositions(models: readonly Pick<UiModel, "provider" | "id" | keyof ModelAge>[], order: readonly string[] | undefined): Map<string, number> {
  const rank = new Map((order ?? []).map((key, index) => [key, index] as const));
  const unranked = order?.length ?? 0;
  const rows = models.map((model) => ({ model, key: modelKey(model) }));
  rows.sort((a, b) => (rank.get(a.key) ?? unranked) - (rank.get(b.key) ?? unranked) || newest(a.model, b.model));
  return new Map(rows.map(({ key }, position) => [key, position]));
}

function trim(value: number): string {
  const scale = value >= 10 ? 10 : 100;
  return String(Math.round(value * scale) / scale);
}

/** `$0.2/$1.2`: input and output per million tokens. */
export function formatPrice(price: UiModelPrice): string {
  return `$${trim(price.input)}/$${trim(price.output)}`;
}

/** `400k`, `1M`, `1.05M` tokens. */
export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${Math.round(tokens / 10_000) / 100}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

export const BILLING_LABELS: Record<BillingFilter, string> = { subscription: "Plan", api: "API", free: "Free" };

/** The access badge of a row: a word and what it means. */
export function billingBadge(model: UiModel): { label: string; title: string } | undefined {
  const billing = modelBilling(model);
  switch (billing) {
    case "subscription": return { label: "Plan", title: "Paid by the subscription plan you signed in with" };
    case "api-key": return { label: "API", title: "Paid per token with an API key" };
    case "free": return { label: "Free", title: "Free to use" };
    case "local": return { label: "Local", title: "Runs on this machine" };
    default: return undefined;
  }
}

/** The same model on the same provider with another context window: the thinking menu's choices, smallest first. */
export function contextChoices(models: readonly UiModel[], current: UiModel | undefined, catalog?: readonly UiModel[]): Array<{ model: UiModel; tokens: number }> {
  if (!current || models.length < 2) return [];
  const family = modelFamily(current);
  const prefix = current.id.slice(0, current.id.lastIndexOf("/") + 1);
  const matches = models.filter((model) => model.provider === current.provider &&
    model.id.slice(0, model.id.lastIndexOf("/") + 1) === prefix && modelFamily(model) === family);
  if (matches.length < 2) return [];
  // Only live ids can be selected. A catalog may supply a missing window size.
  const twins = new Map(matches.map((model) => [model.id, model]));
  if (catalog) for (const listed of catalog) {
    const live = listed.provider === current.provider && twins.get(listed.id);
    if (live) twins.set(live.id, { ...listed, ...live });
  }
  const byWindow = new Map<number, UiModel>();
  for (const model of twins.values()) {
    const tokens = model.contextWindow ?? (/\[1m\]$/iu.test(model.id) ? 1_000_000 : 0);
    if (!byWindow.has(tokens) || model.id === current.id) byWindow.set(tokens, model);
  }
  return byWindow.size > 1 ? [...byWindow].sort(([a], [b]) => a - b).map(([tokens, model]) => ({ model, tokens })) : [];
}
