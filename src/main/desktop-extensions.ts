// esbuild reads ESBUILD_BINARY_PATH while it loads, so this import comes first.
import "./packaged-app.js";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { context, transform, type BuildFailure, type Plugin } from "esbuild";
import type { DesktopExtensionBundle, DesktopExtensionLoadResult } from "../shared/contracts.js";
import { MANIFEST_FILE, isThemeManifest, manifestIncompatibility, parseExtensionManifest, type ExtensionManifest } from "./extension-packages.js";
import { readTrustedPublishers, trustedPublishersPath } from "./extension-signature.js";
import { readPackageGrantIdentity } from "./extension-grant-identity.js";
import { ownPackagesFilePath } from "./own-packages.js";
import { isPackageGranted, readExtensionGrants } from "./extension-grants.js";
import { listInstalledSources, packagesHome } from "./extension-sources.js";
import { describeBuildError, packageBuilds } from "./package-builds.js";
import type { ExtensionHostVersions } from "../shared/extension-compat.js";
import { DEFERRED_SHARED_MODULES } from "../shared/shared-modules.js";
import { tauHomeDir } from "./app-identity.js";

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs"]);

export interface DesktopEntryOptions {
  /** Versions a package's `engines` must accept; an incompatible package has no desktop half either. */
  versions?: ExtensionHostVersions;
  /** Build only these extension ids; everything else in the folders is left alone. */
  only?: readonly string[];
}

/** The id an entry will carry once it is built: the manifest's, or the file's own. */
export function desktopEntryId(entry: DesktopEntryDetailed): string {
  return entry.manifest?.id ?? looseExtensionId(entry.path);
}

/** Where desktop extensions live: one folder for the user, one per project. */
export function desktopExtensionDirectories(cwd: string, home = packagesHome()): Array<{ scope: "global" | "project"; directory: string }> {
  return [
    { scope: "global", directory: join(tauHomeDir(home), "extensions") },
    { scope: "project", directory: join(cwd, ".tau", "extensions") },
  ];
}

export interface DesktopEntryDetailed {
  path: string;
  manifest?: ExtensionManifest;
  /** Absolute path of the stylesheet the manifest names, if it names one. */
  styles?: string;
  /** The package is only that stylesheet; there is no entry to compile. */
  theme?: boolean;
  /** The package folder, for a package. */
  directory?: string;
}

/**
 * The module a theme is loaded as. A theme brings no code, but the registry is
 * what mounts and unmounts a stylesheet, so it arrives as an extension whose
 * whole behaviour is having styles — which is also what makes the switch in
 * Settings turn a theme off.
 */
export function themeExtensionModule(manifest: ExtensionManifest): string {
  return `export default { id: ${JSON.stringify(manifest.id)}, name: ${JSON.stringify(manifest.name)}, activate() {} };\n`;
}

/** One package folder's desktop entry, or the theme it is instead. */
function packageEntry(parsed: ReturnType<typeof parseExtensionManifest>, directory: string): DesktopEntryDetailed | undefined {
  const styles = parsed.stylesEntry ? { styles: parsed.stylesEntry } : {};
  if (parsed.desktopEntry) return { path: parsed.desktopEntry, manifest: parsed.manifest, ...styles, directory };
  if (!isThemeManifest(parsed.manifest)) return undefined;
  return { path: parsed.stylesEntry!, manifest: parsed.manifest, ...styles, theme: true, directory };
}

/** A desktop entry that came from a source in `packages.json` rather than from a folder scan. */
interface SourceEntry {
  scope: "global" | "project";
  entry: DesktopEntryDetailed;
}

/** Every file or `<name>/index.*` in the folder that can be an extension entry, with manifest if it's a package. */
export async function listDesktopExtensionEntriesDetailed(directory: string, options: DesktopEntryOptions = {}): Promise<DesktopEntryDetailed[]> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return [];
  }
  const entries: DesktopEntryDetailed[] = [];
  for (const name of names.sort()) {
    if (name.startsWith(".") || name.startsWith("_") || name === "node_modules") continue;
    const path = join(directory, name);
    const info = await stat(path).catch(() => undefined);
    if (!info) continue;
    if (info.isFile()) {
      if (SOURCE_EXTENSIONS.has(extname(name)) && !/\.(test|spec|d)\.[cm]?[jt]sx?$/u.test(name)) entries.push({ path });
      continue;
    }
    if (!info.isDirectory()) continue;
    // A package folder names its desktop entry in its manifest; without one it has no desktop half.
    const manifest = await readFile(join(path, MANIFEST_FILE), "utf8").catch(() => undefined);
    if (manifest !== undefined) {
      try {
        const parsed = parseExtensionManifest(path, manifest);
        const entry = manifestIncompatibility(parsed.manifest, options.versions) ? undefined : packageEntry(parsed, path);
        if (entry) entries.push(entry);
      } catch {
        // The host reports manifest errors when it loads packages; the desktop side stays quiet.
      }
      continue;
    }
    for (const index of ["index.tsx", "index.ts", "index.jsx", "index.js", "index.mjs"]) {
      const candidate = join(path, index);
      if (await stat(candidate).then((s) => s.isFile()).catch(() => false)) {
        entries.push({ path: candidate });
        break;
      }
    }
  }
  return entries;
}

/** Every file or `<name>/index.*` in the folder that can be an extension entry. */
export async function listDesktopExtensionEntries(directory: string, options: DesktopEntryOptions = {}): Promise<string[]> {
  const detailed = await listDesktopExtensionEntriesDetailed(directory, options);
  return detailed.map((entry) => entry.path);
}

/** A loose extension file has no manifest id; its path names it instead. */
export function looseExtensionId(path: string): string {
  const name = basename(path).replace(/\.[cm]?[jt]sx?$/u, "");
  return `local.${name.toLowerCase().replace(/[^a-z0-9-]+/gu, "-") || "extension"}`;
}

function isIdentifier(name: string): boolean {
  return /^[A-Za-z_$][\w$]*$/u.test(name) && name !== "default";
}

/** The helper every shim imports; only shims resolve it, so it cannot meet a real module. */
const SHARED_RUNTIME = "runtime";

/** Written once per bundle rather than once per shared module. */
const SHARED_RUNTIME_SOURCE = [
  "export function shared(specifier) {",
  "  const m = globalThis.__tauShared?.[specifier];",
  "  if (!m) throw new Error(`Shared module ${specifier} is not available in this workbench`);",
  "  return m;",
  "}",
  `/* @__NO_SIDE_EFFECTS__ */ export function defaultOf(m) { return m && typeof m === "object" && "default" in m ? m.default : m; }`,
].join("\n");

/**
 * Bare imports of the workbench's own libraries resolve to the copies the
 * renderer already runs, published on `globalThis.__tauShared`. Bundling a
 * second React would break hooks; bundling a second icon set would waste
 * megabytes per extension.
 *
 * Without `used`, every name goes through an annotated picker, so esbuild drops
 * the ones the package never imports (`lucide-react` reports some 3000). With
 * the names that survived that pass, one destructuring binds them all, which is
 * some 15 bytes a name smaller than a picker call.
 */
function sharedModuleSource(specifier: string, exportNames: readonly string[], used?: ReadonlySet<string>): string {
  const lines = [
    `import { shared, defaultOf } from ${JSON.stringify(SHARED_RUNTIME)};`,
    `const m = shared(${JSON.stringify(specifier)});`,
    "export default /* @__PURE__ */ defaultOf(m);",
  ];
  if (used) {
    const names = exportNames.filter(isIdentifier);
    const bound = names.filter((name) => used.has(name));
    if (bound.length > 0) lines.push(`export const { ${bound.join(", ")} } = m;`);
    // An import only dead code read still has to resolve; nothing reads these, so esbuild drops them.
    const rest = names.filter((name) => !used.has(name));
    if (rest.length > 0) lines.push(`export let ${rest.join(", ")};`);
    return lines.join("\n");
  }
  // A binding esbuild cannot prove pure is a binding it must keep, and a
  // property read is never provably pure; the picker is annotated pure. The
  // specifier in each call lets the second pass read the survivors back.
  lines.push(`/* @__NO_SIDE_EFFECTS__ */ const pick = (specifier, name) => m[name];`);
  for (const name of exportNames) {
    if (isIdentifier(name)) lines.push(`export const ${name} = /* @__PURE__ */ pick(${JSON.stringify(specifier)}, ${JSON.stringify(name)});`);
  }
  return lines.join("\n");
}

/** The shared names a first-pass bundle still binds, per specifier. */
function survivingSharedNames(code: string): Map<string, Set<string>> {
  const used = new Map<string, Set<string>>();
  for (const match of code.matchAll(/\bpick\d*\("([^"]+)","([^"]+)"\)/gu)) {
    const names = used.get(match[1]!) ?? new Set<string>();
    names.add(match[2]!);
    used.set(match[1]!, names);
  }
  return used;
}

export interface BundleOptions {
  /** Export names per shared specifier, as seen by the renderer that will run the code. */
  sharedExports: Record<string, string[]>;
}

/**
 * Shared modules the renderer only fetches on demand: it reports them with an
 * empty export list, and the host reads the names from its own copy so the
 * shim still binds every named import.
 */
const HOST_RESOLVED_SHARED = new Set<string>(DEFERRED_SHARED_MODULES);
const hostExportNames = new Map<string, Promise<string[]>>();

function sharedExportNamesFor(specifier: string, reported: readonly string[] | undefined): Promise<string[]> {
  if (reported && reported.length > 0) return Promise.resolve([...reported]);
  if (!HOST_RESOLVED_SHARED.has(specifier)) return Promise.resolve([]);
  let names = hostExportNames.get(specifier);
  if (!names) {
    names = import(specifier).then((module: object) => Object.keys(module));
    hostExportNames.set(specifier, names);
  }
  return names;
}

/**
 * Shortens the local names in a bundled dependency's own modules; an
 * extension's names stay. A file that links its own map (xterm) is left alone
 * so the map still reaches its sources.
 */
const vendorNames: Plugin = {
  name: "tau-vendor-names",
  setup(api) {
    api.onLoad({ filter: /[\\/]node_modules[\\/].*\.m?js$/ }, async (args) => {
      const code = await readFile(args.path, "utf8");
      if (/\/\/# sourceMappingURL=/u.test(code)) return undefined;
      const renamed = await transform(code, { loader: "js", minifyIdentifiers: true, sourcemap: "inline", sourcefile: args.path });
      return { contents: renamed.code, loader: "js" };
    });
  },
};

/** Compress bundled kits after resolving shared bindings. User extensions retain their local names. */
export async function bundleKitDesktopExtension(entry: string, options: BundleOptions): Promise<string> {
  const code = await bundleDesktopExtension(entry, options);
  // Compose the inline map with the original TS sources and preserve function names for stack traces.
  const result = await transform(code, {
    format: "esm",
    target: "es2022",
    minify: true,
    keepNames: true,
    sourcemap: "inline",
    sourcefile: basename(entry),
  });
  return result.code;
}

/** Compiles one extension entry to a self-contained ES module. */
export async function bundleDesktopExtension(entry: string, options: BundleOptions): Promise<string> {
  const shared = new Set(Object.keys(options.sharedExports));
  const workingDirectory = dirname(resolve(entry));
  // Undefined in the first pass; the second binds only what the first kept.
  let used: Map<string, Set<string>> | undefined;
  const builder = await context({
    // esbuild embeds module paths in initializer keys, even with whitespace minification.
    absWorkingDir: workingDirectory,
    entryPoints: [resolve(entry)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    // Every window start moves and parses these bytes. The extension's own names stay, so its traces read without the map.
    minifyWhitespace: true,
    minifySyntax: true,
    sourcemap: "inline",
    logLevel: "silent",
    define: {
      "window.tau": "undefined",
    },
    plugins: [vendorNames, {
      name: "tau-shared-modules",
      setup(api) {
        api.onResolve({ filter: /.*/ }, (args) => {
          if (args.namespace === "tau-shared" && args.path === SHARED_RUNTIME) return { path: SHARED_RUNTIME, namespace: "tau-shared" };
          if (!shared.has(args.path)) return undefined;
          return { path: args.path, namespace: "tau-shared" };
        });
        api.onLoad({ filter: /.*/, namespace: "tau-shared" }, async (args) => ({
          contents: args.path === SHARED_RUNTIME
            ? SHARED_RUNTIME_SOURCE
            : sharedModuleSource(args.path, await sharedExportNamesFor(args.path, options.sharedExports[args.path]), used ? used.get(args.path) ?? new Set() : undefined),
          loader: "js",
        }));
      },
    }],
  });
  try {
    const first = await builder.rebuild();
    used = survivingSharedNames(first.outputFiles!.map((file) => file.text).join("\n"));
    // The context keeps every parsed file; only the shims are loaded again.
    const result = await builder.rebuild();
    return withoutGeneratedSources(result.outputFiles!.map((file) => file.text).join("\n"));
  } catch (error) {
    // Diagnostic consumers resolve relative paths from the process's working directory.
    for (const message of (error as BuildFailure).errors ?? []) {
      const location = message.location;
      if (location?.file && (!location.namespace || location.namespace === "file")) location.file = resolve(workingDirectory, location.file);
    }
    throw error;
  } finally {
    await builder.dispose();
  }
}

const INLINE_MAP = /\/\/# sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)/u;

/**
 * Drops the shim sources and third-party package sources from the inline map.
 * Shims are generated bindings (`lucide-react` alone carries some 3000 lines);
 * a bundled dependency's sources (CodeMirror in the Files Kit) outweigh the
 * code itself. Their mappings stay, so stack traces still name the file and
 * line; only the author's own sources keep their text.
 */
export function isGeneratedOrVendored(source: string | undefined): boolean {
  return source !== undefined && (source.startsWith("tau-shared:") || /(^|[\\/])node_modules[\\/]/u.test(source));
}

function withoutGeneratedSources(code: string): string {
  const match = INLINE_MAP.exec(code);
  if (!match) return code;
  try {
    const map = JSON.parse(Buffer.from(match[1], "base64").toString("utf8")) as { sources?: string[]; sourcesContent?: (string | null)[] };
    if (!map.sources || !map.sourcesContent) return code;
    map.sourcesContent = map.sourcesContent.map((content, index) => isGeneratedOrVendored(map.sources![index]) ? null : content);
    return code.replace(match[0], `//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map), "utf8").toString("base64")}`);
  } catch {
    // A map we cannot read is a map we leave alone; the bundle is what matters.
    return code;
  }
}

/**
 * Finds and compiles the desktop extensions for a workspace. Project-level
 * extensions are code from the repository, so they load only where Pi already
 * trusts the project; the user's own folder always loads.
 */
export async function loadDesktopExtensions(
  cwd: string,
  agentDir: string,
  options: BundleOptions & DesktopEntryOptions & { home?: string; grantsFilePath?: string; trusted?: (cwd: string) => boolean },
): Promise<DesktopExtensionLoadResult> {
  const bundles: DesktopExtensionBundle[] = [];
  const errors: DesktopExtensionLoadResult["errors"] = [];
  const skipped: DesktopExtensionLoadResult["skipped"] = [];
  const trusted: (path: string) => boolean = options.trusted ?? (await import("@earendil-works/pi-coding-agent")
    .then(({ ProjectTrustStore }) => (path: string) => new ProjectTrustStore(agentDir).get(path) === true));
  const grantsFile = await readExtensionGrants(options.grantsFilePath);
  const publishers = await readTrustedPublishers(trustedPublishersPath(options.home ?? packagesHome()));
  const only = options.only ? new Set(options.only) : undefined;

  const roots = desktopExtensionDirectories(cwd, options.home);
  const fromSources = await listInstalledSources(cwd, options.home ?? packagesHome());
  const resolved = await Promise.all(fromSources.map(async (installed): Promise<SourceEntry[]> => {
    if (installed.error) return [];
    const manifest = await readFile(join(installed.directory, MANIFEST_FILE), "utf8").catch(() => undefined);
    if (manifest === undefined) return [];
    try {
      const parsed = parseExtensionManifest(installed.directory, manifest);
      const entry = manifestIncompatibility(parsed.manifest, options.versions) ? undefined : packageEntry(parsed, installed.directory);
      return entry ? [{ scope: installed.scope, entry }] : [];
    } catch {
      // The host reports manifest errors when it loads packages; the desktop side stays quiet.
      return [];
    }
  }));
  const sourceEntries = resolved.flat();

  for (const { scope, directory } of roots) {
    const own = await listDesktopExtensionEntriesDetailed(directory, { versions: options.versions });
    const installed = sourceEntries.filter((found) => found.scope === scope).map((found) => found.entry);
    const found = [...own, ...installed.filter((entry) => !own.some((candidate) => candidate.path === entry.path))];
    const entries = only ? found.filter((entry) => only.has(desktopEntryId(entry))) : found;
    if (entries.length === 0) continue;
    if (scope === "project" && !trusted(cwd)) {
      skipped.push({ directory, reason: "The project is not trusted in Pi, so its desktop extensions stay off.", untrustedProject: cwd });
      continue;
    }
    for (const entry of entries) {
      const folder = entry.directory ?? dirname(entry.path);
      const attempt = { ...(entry.manifest ? { id: entry.manifest.id } : {}), directory: folder, half: "desktop" as const, entry: entry.path };
      try {
        const permissions = entry.manifest?.permissions ?? [];
        // A theme runs no code and asks for nothing, so there is no grant to wait for.
        const granted = entry.theme || !entry.manifest || isPackageGranted(entry.manifest, grantsFile.grants, await readPackageGrantIdentity(folder, entry.manifest, publishers, ownPackagesFilePath(options.grantsFilePath)));
        const code = !granted ? "" : entry.theme ? themeExtensionModule(entry.manifest!) : await bundleDesktopExtension(entry.path, options);
        if (granted && !entry.theme) packageBuilds.record({ ...attempt, at: Date.now(), ok: true });
        const styles = granted && entry.styles ? await readFile(entry.styles, "utf8") : undefined;
        bundles.push({
          id: desktopEntryId(entry),
          ...(entry.manifest ? { manifestId: entry.manifest.id } : {}),
          path: entry.path,
          scope,
          projectPath: scope === "project" ? cwd : undefined,
          code,
          ...(styles ? { styles } : {}),
          permissions,
          granted,
          ...(entry.theme ? { theme: true } : {}),
          ...(entry.manifest?.source ? { source: entry.manifest.source } : {}),
          ...(entry.manifest?.engines ? { engines: { ...entry.manifest.engines } } : {}),
        });
      } catch (error) {
        const failure = describeBuildError(error, folder);
        if (!entry.theme) packageBuilds.record({ ...attempt, at: Date.now(), ok: false, ...failure });
        errors.push({ path: entry.path, ...failure });
      }
    }
  }
  return { bundles, errors, skipped };
}

/** Human-readable name for a bundle, used before its module has told us its own. */
export function desktopExtensionLabel(path: string): string {
  const name = basename(path);
  return /^index\./u.test(name) ? basename(dirname(path)) : name.replace(/\.[^.]+$/u, "");
}
