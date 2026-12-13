import { recentModel } from "../shared/model-date";

/** Fallback for older generations still advertised without deprecation metadata. */
export interface ModelManifestEntry {
  provider?: string | RegExp;
  id: RegExp;
  status?: "legacy";
  badge?: "new";
}

export interface ModelPresentation {
  legacy: boolean;
  badge?: "new";
}

export const MODEL_MANIFEST: readonly ModelManifestEntry[] = [
  { provider: "anthropic", id: /^claude-(?:2|3|opus-4|sonnet-4)(?!\d)/u, status: "legacy" },
  { provider: "anthropic", id: /^claude-haiku-4(?!\d|-5)/u, status: "legacy" },
  { provider: /openai/u, id: /^(?:gpt-3|gpt-4|o[134]|codex-mini|chatgpt-4o|gpt-realtime)(?!\d)/u, status: "legacy" },
  { provider: /openai/u, id: /^gpt-5(?:\.[1-5])?(?:-|$)/u, status: "legacy" },
  { provider: /google|gemini/u, id: /^gemini-(?:1|2)\.|^gemini-3(?:-|\.[0-4](?!\d))/u, status: "legacy" },
];

function providerMatches(rule: string | RegExp | undefined, provider: string): boolean {
  if (rule === undefined) return true;
  return typeof rule === "string" ? rule === provider : rule.test(provider);
}

export function modelPresentation(model: { provider: string; id: string; releasedAt?: string; availableSince?: number; deprecated?: boolean }, manifest: readonly ModelManifestEntry[] = MODEL_MANIFEST, now = Date.now()): ModelPresentation {
  const presentation: ModelPresentation = { legacy: model.deprecated === true };
  for (const entry of manifest) {
    if (!providerMatches(entry.provider, model.provider) || !entry.id.test(model.id)) continue;
    if (entry.status === "legacy") presentation.legacy = true;
    if (entry.badge) presentation.badge = entry.badge;
  }
  if (presentation.legacy) return { legacy: true };
  if (recentModel(model, now)) presentation.badge = "new";
  return presentation;
}
