import { useMemo, useState } from "react";
import { Sparkles, X } from "lucide-react";
import type { UiModel, UiRuntimeCatalog } from "../../shared/contracts";
import { modelDisplayName, modelKey } from "../../shared/model-preferences";
import { withPriceOverride } from "../../shared/model-prices";
import { useClientStorage } from "../client-storage-context";
import { modelPresentation } from "../model-manifest";
import type { PreferencesState } from "../preferences";
import { offeringKey } from "./model-offerings";

const DISMISSED = "tau.dismissed-models.v1";

interface Options {
  current: UiModel;
  catalog: UiRuntimeCatalog;
  live: readonly UiModel[];
  settings: Pick<PreferencesState, "modelPreferences" | "modelPrices">;
}

/** One relevant notice for the current account. A different family only gets a link to inspect it. */
export function modelNotice({ current, catalog, live, settings }: Options) {
  if (catalog.status) return;
  const source = catalog.models.find((m) => m.provider === current.provider && m.id === current.id);
  if (!source) return;
  const preferences = settings.modelPreferences[catalog.kind];
  const hidden = new Set(preferences?.hidden);
  let target: UiModel | undefined;
  let selectable: Set<string> | undefined;
  for (const model of catalog.models) {
    if (model.provider !== source.provider || model.id === source.id || model.deprecated ||
        model.billing !== source.billing || model.login !== source.login) continue;
    const upgrade = model.id === source.upgrade;
    if (!upgrade && (!model.availableSince || (source.availableSince ?? 0) >= model.availableSince)) continue;
    const { legacy, badge } = modelPresentation(model);
    if (legacy || (!upgrade && !badge) || hidden.has(modelKey(model))) continue;
    selectable ??= new Set(live.map(modelKey));
    if (!selectable.has(modelKey(model))) continue;
    if (upgrade) { target = model; break; }
    if (!target || model.availableSince! > target.availableSince!) target = model;
  }
  if (!target) return;
  const direct = source.upgrade === target.id;
  const before = withPriceOverride(source, settings.modelPrices).model.price;
  const after = withPriceOverride(target, settings.modelPrices).model.price;
  const higher = target.billing === "api-key" && !!before && !!after && (after.input > before.input || after.output > before.output ||
    (after.cacheRead ?? after.input) > (before.cacheRead ?? before.input) ||
    (after.cacheWrite ?? after.input) > (before.cacheWrite ?? before.input));
  return { target, direct, higher, name: modelDisplayName(target, preferences), key: offeringKey(catalog.kind, target) };
}

export function ModelNotice({ current, live, catalog, settings, onSwitch, onReview }: Options & {
  onSwitch(model: UiModel): void;
  onReview(id: string): void;
}) {
  const storage = useClientStorage();
  const [dismissed, setDismissed] = useState<string[]>(() => {
    try {
      const keys: unknown = JSON.parse(storage.get(DISMISSED) ?? "[]");
      if (Array.isArray(keys)) return keys.filter((key) => typeof key === "string").slice(-128);
    } catch { /* A damaged preference should never prevent composing. */ }
    return [];
  });
  const result = useMemo(() => modelNotice({ current, live, catalog, settings }), [current, live, catalog, settings]);
  if (!result || dismissed.includes(result.key)) return null;
  const { name, target, direct, higher } = result;
  const dismiss = () => {
    const next = [...dismissed, result.key].slice(-128);
    setDismissed(next);
    try { storage.set(DISMISSED, JSON.stringify(next)); } catch { /* Still dismissed in this window. */ }
  };
  return <div className="composer-adjusted model-notice" role="status">
    <Sparkles size={14} aria-hidden />
    <span>{direct ? "Newer model available" : "Now available"} · <strong dir="auto">{name}</strong>{higher ? " · Higher API rates" : null}</span>
    {direct && !higher
      ? <button type="button" aria-label={"Switch to " + name} onClick={() => onSwitch(target)}>Switch</button>
      : <button type="button" aria-label={"Review " + name} onClick={() => onReview(target.id)}>Review</button>}
    <button type="button" aria-label={"Dismiss suggestion for " + name} onClick={dismiss}><X size={14} /></button>
  </div>;
}
