import type { ManualChunkMeta, RollupLog } from "rollup";
import { readLucideExports } from "./icon-set";

const LUCIDE_ICON = /\/lucide-react\/dist\/esm\/icons\/([\w-]+)\.mjs$/u;
/**
 * Small modules lazy surfaces import, under `src/`. None imports a stylesheet
 * or another lazy chunk's module: either would change the order in which
 * dynamic imports add stylesheets, and so the cascade.
 */
export const COMMON_MODULES = [
  "shared/runtime-version.ts",
  "shared/host-updates.ts",
  "shared/background-work.ts",
  "workbench/thread-row-status.ts",
  "workbench/host-update-store.ts",
  "renderer/runtime-models.ts",
  "renderer/machine-updates.ts",
  "renderer/runtime-update-toasts.ts",
  "renderer/host-version-update-controls.tsx",
  "renderer/file-mention-expander.ts",
  "renderer/pairing/pairing-format.ts",
  "renderer/touch/sheet-drag.ts",
  "renderer/components/composer-fold.ts",
  "renderer/components/when-pick.ts",
  "renderer/components/VirtualList.tsx",
  "renderer/components/ChangesTree.tsx",
  "renderer/components/ui/Feedback.tsx",
  "renderer/components/ui/escape-layers.ts",
  "renderer/settings/page-action.tsx",
  "renderer/settings/page-sections.tsx",
  "renderer/settings/page-head.tsx",
  "shared/extension-permissions.ts",
  "renderer/settings/provider-card-state.ts",
  "renderer/settings/connections-format.ts",
  "renderer/cost-sections.ts",
  "renderer/components/FileSource.tsx",
  "renderer/components/TranscriptSearch.tsx",
  "renderer/components/MessageActions.tsx",
  "renderer/components/TranscriptTurnNavigation.tsx",
  "renderer/pairing/PairingRequestWatcher.tsx",
  "renderer/components/ExtensionPrompt.tsx",
  "renderer/settings/palette-menus.tsx",
  "renderer/settings/runtime-control-runs.ts",
  "renderer/components/composer-vim-normal.ts",
  "renderer/components/Menu.tsx",
  "renderer/components/ProjectSources.tsx",
  "renderer/submission-environment.ts",
  "renderer/queued-message-actions.ts",
  "workbench/submission-controller.ts",
  "workbench/submission-queue.ts",
  "workbench/config-layers-store.ts",
  "shared/config-layers.ts",
  "workbench/submission-optimistic.ts",
  "renderer/components/DraftRow.tsx",
  "renderer/settings/setting-state.tsx",
  "renderer/settings/settings-search.ts",
  "renderer/settings/settings-nav.ts",
  "renderer/components/ThreadRow.tsx",
  "renderer/components/ui/MiddleTruncate.tsx",
  "renderer/components/ui/menu-navigation.ts",
];
const COMMON = new Set(COMMON_MODULES.map((path) => `/src/${path}`));

export interface EntryGraph {
  /** The modules the entry reaches through static imports, packages left out. */
  modules: Set<string>;
  /** The icon files those modules import by name, or none when one takes lucide's whole namespace. */
  icons: Set<string> | undefined;
}

const lazySurfaces = new WeakMap<ManualChunkMeta["getModuleInfo"], Set<string>>();
const graphs = new WeakMap<ManualChunkMeta["getModuleInfo"], EntryGraph>();

/** The entry's static graph. Icons are read from the imports: lucide's barrel reaches every icon. */
export function entryGraph({ getModuleIds, getModuleInfo }: ManualChunkMeta, exports: ReadonlyMap<string, string> = readLucideExports()): EntryGraph {
  const modules = new Set<string>();
  let icons: Set<string> | undefined = new Set<string>();
  const queue = [...getModuleIds()].filter((id) => getModuleInfo(id)?.isEntry);
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (modules.has(id) || id.includes("/node_modules/")) continue;
    modules.add(id);
    const info = getModuleInfo(id);
    queue.push(...(info?.importedIds ?? []));
    for (const node of info?.ast?.body ?? []) {
      if (!("source" in node) || node.source?.value !== "lucide-react") continue;
      for (const specifier of node.type === "ExportAllDeclaration" ? [undefined] : node.specifiers) {
        const name = specifier?.type === "ImportSpecifier" ? specifier.imported : specifier?.type === "ExportSpecifier" ? specifier.local : undefined;
        // Names that are no icon (`Icon`, `createLucideIcon`) are not in the map.
        const file = name && exports.get(name.type === "Identifier" ? name.name : String(name.value));
        if (!name) icons = undefined;
        else if (file) icons?.add(file);
      }
    }
  }
  return { modules, icons };
}

/** What the desktop and browser builds of the renderer share. */
export const rendererBuild = {
  output: {
    onlyExplicitManualChunks: true,
    manualChunks(id: string, meta: ManualChunkMeta) {
      // Every first highlight needs the core and a grammar. Keep their common
      // grammar code in one lazy chunk, with registration still per language.
      if (/\/node_modules\/highlight\.js\//u.test(id) || id.endsWith("/renderer/components/highlight-typescript.ts")) return "syntax-highlighting";
      if (!graphs.has(meta.getModuleInfo)) graphs.set(meta.getModuleInfo, entryGraph(meta));
      const entry = graphs.get(meta.getModuleInfo)!;
      // Keep the complete static dependency graph of lazy document and picker
      // surfaces together, including their styles; splitting an intermediate
      // helper back out can create a chunk cycle and reorder the cascade.
      if (!lazySurfaces.has(meta.getModuleInfo)) {
        const documents = new Set<string>();
        const pending = [...meta.getModuleIds()].filter((module) => /\/renderer\/components\/(?:Markdown|Stage|ReviewMode|UpdateCenter|WindowShellUi|RuntimeInstanceUi|SignInUi|ReloadCurtain|ReloadConflictDialog|DiffStack|DiffView|FileViewer|AttachmentLightbox|ComposerMenu|ComposerChipLayer|ComposerNotice|ModelNotice|ModelPicker|ProjectPicker|CommandPalette|ThreadTreeModal|AddModelProviderModal|SystemPromptModal|GoalPill)\.tsx$/u.test(module) || COMMON.has(module.slice(module.lastIndexOf("/src/"))));
        while (pending.length) {
          const module = pending.pop()!;
          if (documents.has(module) || entry.modules.has(module) || module.includes("/node_modules/")) continue;
          documents.add(module);
          pending.push(...(meta.getModuleInfo(module)?.importedIds ?? []));
        }
        lazySurfaces.set(meta.getModuleInfo, documents);
      }
      if (lazySurfaces.get(meta.getModuleInfo)!.has(id)) return "common";
      // Queue, scheduling and send controls are often opened in succession.
      // Share their lazy chunk and keep the composer entry independent of it.
      if (!entry.modules.has(id) && /\/renderer\/components\/(?:(?:BackgroundPill|QueueShelf|ComposerSendChooser|PlanSheet|ui\/WhenPicker)\.tsx|composer-send-choice\.ts)$/u.test(id)) return "composer-actions";
      // Parser packages serve only the deferred Markdown surfaces.
      if (/\/node_modules\/(?:micromark(?:-[^/]+)?|mdast-util-[^/]+|unist-util-[^/]+|decode-named-character-reference|ccount|devlop)\//u.test(id)) return "common";
      // Controls and row layout already import each other. Keep the shared
      // Settings primitives together, without pulling in any Settings page.
      // The nearby-host list has no stylesheet and already imports these primitives.
      if (/\/renderer\/settings\/(?:controls\.tsx|settings-layout\.tsx|NearbyMachineList\.tsx)$/u.test(id)) return "settings-controls";
      // One lazy chunk for what several surfaces share: the dialogs, the icons only
      // lazy code draws and small helpers. One chunk each costs more than it saves.
      if (/\/renderer\/components\/ui\/(?:Dialog|ConfirmDialog)\.tsx$/u.test(id)) return "common";
      const icon = LUCIDE_ICON.exec(id)?.[1];
      const common = COMMON.has(id.slice(id.lastIndexOf("/src/")));
      if (icon || common) {
        if (!graphs.has(meta.getModuleInfo)) graphs.set(meta.getModuleInfo, entryGraph(meta));
        // Never what the entry imports itself, which would load the chunk at start-up.
        if (icon) return entry.icons && !entry.icons.has(icon) ? "common" : undefined;
        return entry.modules.has(id) ? undefined : "common";
      }
      // Pairing stays lazy unless the entry itself needs one of its helpers.
      // Forcing an entry dependency into this chunk would make the entry and
      // pairing import each other.
      if (/\/src\/web\/connect\/(?:offer|socket|storage)\.ts$|\/src\/shared\/managed-connections\.ts$/u.test(id)) return entry.modules.has(id) ? undefined : "browser-connect";
      // The touch-only list and navigation helpers would otherwise need a
      // second script before any of the thread rows could render.
      if (!entry.modules.has(id) && /\/renderer\/touch\/(?:steady-rows|thread-list-sources|compact-list-order|use-message-search|thread-url|page-url)\.ts$/u.test(id)) return "touch-surfaces";
      // These surfaces are loaded together on compact clients. One lazy chunk
      // avoids repeated imports and keeps message sheets out of the entry.
      return /\/renderer\/touch\/(?!Sheet\.tsx$).*\.tsx$/u.test(id) ? "touch-surfaces" : undefined;
    },
  },
  // A chunk cycle, such as one through the common chunk, reorders lazy stylesheets.
  onwarn(warning: RollupLog, warn: (warning: RollupLog) => void) {
    if (warning.code === "CIRCULAR_CHUNK") throw new Error(warning.message);
    warn(warning);
  },
  // The oldest engines the renderer already needs (`structuredClone`, `Array.prototype.at`).
  // Vite's default lowers every class field to a helper call, 18 KB of the initial script.
  target: ["es2022", "chrome98", "edge98", "firefox94", "safari15.4"],
  // Vite's default, which `target` would otherwise change for the stylesheet too.
  cssTarget: ["es2020", "edge88", "firefox78", "chrome87", "safari14"],
};
