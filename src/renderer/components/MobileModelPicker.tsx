import { useMemo, useState, type ReactNode } from "react";
import { CalendarDays, ChevronDown, ChevronUp, Search, Star } from "lucide-react";
import { Sheet } from "../deferred-surfaces";
import { MakerMark, RuntimeMark, RuntimeMarks } from "./ModelPickerRow";
import { billingBadge, searchOfferings, sortOfferings, type Offering } from "./model-offerings";
import { modelMaker, type ModelEntry } from "./model-entries";
import { providerLabel } from "./ProviderIconStack";

export function MobileModelPicker({ initialQuery = "", offerings, newReleases, entryOf, activeKey, onChoose, onFavourite, onClose, thinking, unavailable, refresh, refreshNote, missingUpdate }: {
  initialQuery?: string;
  missingUpdate?(query: string): ReactNode;
  offerings: readonly Offering[];
  newReleases: readonly Offering[];
  entryOf(way: Offering): ModelEntry | undefined;
  activeKey: string | undefined;
  onChoose(way: Offering): void;
  onFavourite(key: string): void;
  onClose(): void;
  thinking: ReactNode;
  unavailable?: ReactNode;
  refresh?: ReactNode;
  refreshNote?: ReactNode;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [favourites, setFavourites] = useState(false);
  const [releases, setReleases] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlyMap<string, boolean>>(new Map());
  const needle = query.trim();
  const source = releases ? newReleases : offerings;
  const matches = useMemo(() => {
    const sort = releases ? "newest" : "relevance";
    const results = needle ? searchOfferings(source, needle, sort, providerLabel) : sortOfferings(source, sort);
    return results.filter((way) => (!favourites || way.favourite) && (needle || !way.legacy || way.favourite || way.key === activeKey));
  }, [activeKey, favourites, needle, releases, source]);
  const groups = useMemo(() => {
    if (releases) return [];
    const byRuntime = new Map<string, Offering[]>();
    for (const way of matches) {
      const group = byRuntime.get(way.runtime) ?? [];
      group.push(way);
      byRuntime.set(way.runtime, group);
    }
    return [...byRuntime].sort(([a], [b]) => runtimeRank(a) - runtimeRank(b));
  }, [matches, releases]);

  const row = (way: Offering) => {
    const name = way.name ?? way.model.name;
    const date = way.isNew && way.model.releasedAt;
    // The chronological list has no runtime headings. Keep distinct plans,
    // gateways and accounts identifiable even when model names are identical.
    const route = releases ? [way.runtimeLabel, providerLabel(way.model.provider), billingBadge(way.model)?.label]
      .filter((part, index, parts) => part && parts.indexOf(part) === index).join(" · ") : undefined;
    const label = [name, route, date && "released " + date].filter(Boolean).join(", ");
    return <div key={way.key} className="mobile-model-row" data-current={way.key === activeKey || undefined}>
      <button className="mobile-model-choice" role="radio" aria-label={label} aria-checked={way.key === activeKey} onClick={() => onChoose(way)}>
        <i aria-hidden />
        <span className="mobile-model-mark"><MakerMark maker={modelMaker(way.model)} /></span>
        <span className="mobile-model-text">
          <strong dir="auto">{name}</strong>
          {route ? <small dir="auto">{route}{date ? <> · <time dateTime={date}>{date}</time></> : null}</small> :
            <small className="model-facts">{way.isNew ? <span className="model-badge model-badge-new">NEW</span> : null}<RuntimeMarks ways={entryOf(way)?.ways ?? [way]} /></small>}
        </span>
      </button>
      <button className="mobile-model-star" aria-label={`Favourite ${name}`} aria-pressed={way.favourite} onClick={() => onFavourite(way.key)}><Star size={22} fill={way.favourite ? "currentColor" : "none"} /></button>
    </div>;
  };

  return <Sheet title="Thread settings" presentation="page" className="mobile-model-picker" onClose={onClose}>
    <div className="mobile-model-search">
      <Search size={22} /><input dir="auto" aria-label="Find a model" placeholder="Find a model" value={query} onChange={(event) => setQuery(event.target.value)} />
      <button aria-label="Show favourite models" aria-pressed={favourites} onClick={() => setFavourites((value) => !value)}><Star size={22} fill={favourites ? "currentColor" : "none"} /></button>
    </div>
    {refresh || releases || newReleases.length ? <div className="mobile-model-actions">
      {releases || newReleases.length ? <button type="button" aria-pressed={releases} onClick={() => setReleases(!releases)}><CalendarDays size={16} aria-hidden />New releases</button> : null}
      {refresh}
    </div> : null}
    {refreshNote}
    {releases && matches.length ? <div className="mobile-choice-card" role="radiogroup" aria-label="New releases">{matches.map(row)}</div> : null}
    {groups.map(([runtime, ways]) => {
      const open = expanded.get(runtime) ?? (Boolean(needle) || ways.length <= 20);
      return <section key={runtime}>
        <button className="mobile-model-group" aria-expanded={open} onClick={() => setExpanded((previous) => new Map(previous).set(runtime, !open))}>
          <span className="mobile-model-mark"><RuntimeMark kind={runtime} /></span><span dir="auto">{ways[0]!.runtimeLabel}</span>{!open ? <small>{ways.length}</small> : null}{!open ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
        </button>
        {open ? <div className="mobile-choice-card" role="radiogroup" aria-label={`${ways[0]!.runtimeLabel} models`}>{ways.map(row)}</div> : null}
      </section>;
    })}
    {matches.length ? null : <p>No matching models</p>}
    {!matches.length && !releases && !favourites && needle ? missingUpdate?.(needle) : null}
    {unavailable}
    {thinking}
  </Sheet>;
}

function runtimeRank(runtime: string): number {
  const rank = ["codex", "claude-code", "opencode", "antigravity", "pi"].indexOf(runtime);
  return rank < 0 ? 5 : rank;
}
