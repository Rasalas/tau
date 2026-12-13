import { errorMessage } from "./error-message";
import type { HostSnapshot, ThreadBackendKind, UiModel, UiRuntimeCatalog, UiRuntimeCatalogStatus } from "../shared/contracts";
import type { NewThreadDraft } from "./draft-store";

export type RuntimeCatalogEntry =
  | { status: "loading" }
  | { status: "ready"; catalog: UiRuntimeCatalog }
  /** `reason` is the host's status for it, when the runtime said why. */
  | { status: "unavailable"; message?: string; reason?: UiRuntimeCatalogStatus; catalog?: UiRuntimeCatalog };

/** What the store asks the host; `HostClient` answers both. */
export interface RuntimeCatalogPort {
  runtimeCatalog(kind: ThreadBackendKind): Promise<UiRuntimeCatalog | undefined>;
  runtimeCatalogs(revalidate: boolean, known: Record<string, number>): Promise<UiRuntimeCatalog[]>;
}

const MAX_AGE_MS = 2 * 60 * 1000;
const EMPTY: ReadonlyMap<ThreadBackendKind, RuntimeCatalogEntry> = new Map();

/** A catalog with models is ready even when its last refresh failed; one without says why. */
export function catalogEntry(catalog: UiRuntimeCatalog | undefined): RuntimeCatalogEntry {
  if (!catalog) return { status: "unavailable" };
  if (catalog.models.length > 0 || (!catalog.note && !catalog.status)) return { status: "ready", catalog };
  return { status: "unavailable", ...(catalog.note ? { message: catalog.note } : {}), ...(catalog.status ? { reason: catalog.status } : {}), catalog };
}

/**
 * What each runtime offers a thread that does not exist yet, as the host
 * holds it. A picker that opens asks for every catalog the store does not
 * hold yet and makes the host revalidate the old ones; the host's
 * `runtime-catalog` events (`apply`) keep the rest current. A draft bound
 * for one runtime asks for that one, at most every two minutes.
 */
export class RuntimeCatalogStore {
  private readonly entries = new Map<ThreadBackendKind, { entry: RuntimeCatalogEntry; at: number }>();
  private readonly requesting = new Set<ThreadBackendKind>();
  private readonly listeners = new Set<() => void>();
  private view: ReadonlyMap<ThreadBackendKind, RuntimeCatalogEntry> = EMPTY;
  private listing: Promise<void> | undefined;
  private holding: Promise<void> | undefined;

  constructor(private readonly port: RuntimeCatalogPort, private readonly now: () => number = Date.now) {}

  get = (kind: ThreadBackendKind): RuntimeCatalogEntry | undefined => this.entries.get(kind)?.entry;

  /** Every runtime's entry; the same map until one changes. */
  all = (): ReadonlyMap<ThreadBackendKind, RuntimeCatalogEntry> => this.view;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** Asks the host unless a fresh answer or a request is already there. */
  request(kind: ThreadBackendKind): void {
    const held = this.entries.get(kind);
    if (this.requesting.has(kind) || (held && this.now() - held.at < MAX_AGE_MS)) return;
    this.requesting.add(kind);
    // Keep an existing list usable while the host revalidates it.
    if (!held) this.put(kind, { status: "loading" });
    const requested = this.entries.get(kind);
    this.port.runtimeCatalog(kind).then(
      (catalog) => {
        if (catalog) this.apply(catalog);
        else if (this.entries.get(kind) === requested) this.put(kind, catalogEntry(undefined));
      },
      (error: unknown) => {
        if (this.entries.get(kind) === requested && requested?.entry.status !== "ready") {
          this.put(kind, { status: "unavailable", message: errorMessage(error) });
        }
      },
    ).finally(() => this.requesting.delete(kind));
  }

  /**
   * A picker opened: every catalog not held yet, and the host asks again the
   * ones some minutes old. Resolves once the host answered with what it holds.
   * `revalidate: false` only takes what the host holds, so it starts no program.
   */
  refresh(revalidate = true): Promise<void> {
    const running = revalidate ? this.listing : this.listing ?? this.holding;
    if (running) return running;
    const known: Record<string, number> = {};
    for (const [kind, { entry }] of this.entries) {
      const checkedAt = entry.status === "loading" ? undefined : entry.catalog?.checkedAt;
      if (checkedAt !== undefined) known[kind] = checkedAt;
    }
    const listing = this.port.runtimeCatalogs(revalidate, known).then(
      (catalogs) => {
        let changed = false;
        for (const catalog of catalogs) if (this.accept(catalog)) changed = true;
        if (changed) this.publish();
      },
      () => undefined,
    ).finally(() => {
      if (this.listing === listing) this.listing = undefined;
      if (this.holding === listing) this.holding = undefined;
    });
    if (revalidate) this.listing = listing;
    else this.holding = listing;
    return listing;
  }

  /** A catalog the host sent, asked for or not. */
  apply(catalog: UiRuntimeCatalog): void {
    if (this.accept(catalog)) this.publish();
  }

  private accept(catalog: UiRuntimeCatalog): boolean {
    const held = this.entries.get(catalog.kind);
    const current = held?.entry.status !== "loading" ? held?.entry.catalog?.checkedAt : undefined;
    if (current !== undefined && catalog.checkedAt !== undefined && current >= catalog.checkedAt) {
      if (held && current === catalog.checkedAt) held.at = this.now();
      return false;
    }
    this.entries.set(catalog.kind, { entry: catalogEntry(catalog), at: this.now() });
    return true;
  }

  private put(kind: ThreadBackendKind, entry: RuntimeCatalogEntry): void {
    this.entries.set(kind, { entry, at: this.now() });
    this.publish();
  }

  private publish(): void {
    this.view = new Map([...this.entries].map(([key, held]) => [key, held.entry]));
    for (const listener of [...this.listeners]) listener();
  }
}

/** A model's levels in a catalog; Pi's go by `provider/id`, since an id recurs across its providers. */
export const catalogLevels = (catalog: UiRuntimeCatalog | undefined, model: UiModel): string[] =>
  catalog?.thinkingLevels[`${model.provider}/${model.id}`] ?? catalog?.thinkingLevels[model.id] ?? [];

/**
 * The snapshot a draft shows its composer: the catalog's models and levels
 * of the runtime it is bound for, with what the draft chose already applied.
 * On the thread's own runtime it takes over only for a model the draft chose.
 * Without a catalog the snapshot stays as it was, and the composer's pickers
 * stay off for a draft bound for another runtime.
 */
/**
 * Whether a new thread's draft can send images: its model says so where the
 * catalog knows; otherwise Pi answers through its prepared thread, and every
 * other runtime takes images.
 */
export function draftImageInput(runtime: ThreadBackendKind, model: UiModel | undefined, prepared: boolean | undefined): boolean {
  if (model?.images !== undefined) return model.images;
  return runtime === "pi" ? prepared === true : true;
}

export function draftRuntimeSnapshot(snapshot: HostSnapshot, draft: NewThreadDraft, runtime: ThreadBackendKind, entry: RuntimeCatalogEntry | undefined): HostSnapshot {
  if (entry?.status !== "ready") return snapshot;
  const { catalog } = entry;
  const chosen = (draft.selectionRuntime ?? "pi") === runtime;
  const own = runtime === (snapshot.backendKind ?? "pi");
  const picked = chosen && draft.model && catalog.models.find((candidate) => candidate.id === draft.model!.id && candidate.provider === draft.model!.provider);
  if (own && !picked) return snapshot;
  const model: UiModel | undefined = picked || catalog.model;
  const levels = model ? catalogLevels(catalog, model) : [];
  // Pi starts a thread at "medium" where the model has it; other runtimes list their default first.
  const level = chosen && draft.thinkingLevel && levels.includes(draft.thinkingLevel) ? draft.thinkingLevel : runtime === "pi" && levels.includes("medium") ? "medium" : levels[0];
  const { contextUsage: _context, usage: _usage, model: _visible, ...rest } = snapshot;
  return {
    ...rest,
    backendKind: runtime,
    models: own ? snapshot.models : [...catalog.models],
    ...(model ? { model } : {}),
    thinkingLevel: level ?? "",
    thinkingLevels: [...levels],
    ...(!own && catalog.runtimeCapabilities ? { runtimeCapabilities: catalog.runtimeCapabilities } : {}),
  };
}
