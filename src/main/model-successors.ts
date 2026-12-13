import type { UiModel } from "../shared/contracts.js";
import { recentModel } from "../shared/model-date.js";
import { modelKey } from "../shared/model-preferences.js";

interface Series { key: string; version: number[] }

/** Keep the namespace, tier, size, context variant and channel. Only a version may change. */
function series(model: UiModel): Series | undefined {
  const id = model.id.toLowerCase().replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/u, "");
  const slash = id.lastIndexOf("/") + 1;
  const name = id.slice(slash).replace(/_/gu, "-");
  // Do not mistake parameter counts, context lengths or date stamps for releases.
  const match = /^([a-z][a-z.-]*?)(\d{1,2}(?:\.\d{1,2}){0,2})(?=$|[-:[/])/u.exec(name);
  if (!match) return;
  const version = match[2].split(".").map(Number);
  let suffix = name.slice(match[0].length);
  // Claude's dashed minor version, e.g. opus-4-6. Preserve size suffixes like -8b.
  const minor = /^-(\d{1,2})(?=$|[-:[/])/u.exec(suffix);
  if (version.length === 1 && minor && name.startsWith("claude-")) {
    version.push(Number(minor[1]));
    suffix = suffix.slice(minor[0].length);
  }
  return { key: JSON.stringify([model.provider, model.billing, model.login, id.slice(0, slash), match[1], suffix]), version };
}

function newer(a: Series, b: Series): boolean {
  for (let i = 0; i < 3; i++) {
    const delta = (a.version[i] ?? 0) - (b.version[i] ?? 0);
    if (delta) return delta > 0;
  }
  return false;
}

function compatible(from: UiModel, to: UiModel, now: number): boolean {
  return from.provider === to.provider && from.id !== to.id && !to.deprecated &&
    from.billing === to.billing && from.login === to.login &&
    !(from.images && to.images === false) && !(from.reasoning && to.reasoning === false) &&
    !(from.contextWindow && to.contextWindow && to.contextWindow < from.contextWindow) &&
    !(from.maxOutput && to.maxOutput && to.maxOutput < from.maxOutput) &&
    !(to.releasedAt && (Date.parse(to.releasedAt) > now || (from.releasedAt && to.releasedAt < from.releasedAt)));
}

/** Called only on a successful probe. Never treat a first login as a batch of new models. */
export function modelChanges<T extends UiModel>(models: readonly T[], previous: readonly UiModel[], now: number): T[] {
  const providers = new Set(previous.map((m) => m.provider));
  const before = new Map(previous.map((m) => [modelKey(m), m]));
  const offered = new Map<string, T>();
  const candidates = new Map<string, { model: T; series: Series }[]>();
  const versions = new Map<T, Series>();
  const rows = models.map((raw) => {
    const key = modelKey(raw);
    const old = before.get(key);
    const since = old ? old.availableSince : providers.has(raw.provider) ? now : undefined;
    const model = since === undefined ? raw : { ...raw, availableSince: since };
    offered.set(key, model);
    const group = series(model);
    if (!group) return model;
    versions.set(model, group);
    if (model.deprecated || !recentModel(model, now)) return model;
    const family = candidates.get(group.key);
    if (family) family.push({ model, series: group });
    else candidates.set(group.key, [{ model, series: group }]);
    return model;
  });

  for (const family of candidates.values()) {
    family.sort((a, b) => newer(a.series, b.series) ? -1 : newer(b.series, a.series) ? 1 : 0);
  }
  return rows.map((model) => {
    const explicit = model.upgrade && offered.get(model.provider + "/" + model.upgrade);
    if (explicit && compatible(model, explicit, now)) return model;
    const group = versions.get(model);
    if (group) {
      for (const candidate of candidates.get(group.key) ?? []) {
        if (!newer(candidate.series, group)) break;
        if (compatible(model, candidate.model, now)) return { ...model, upgrade: candidate.model.id };
      }
    }
    if (!model.upgrade) return model;
    const clean = { ...model };
    delete clean.upgrade;
    return clean;
  });
}
