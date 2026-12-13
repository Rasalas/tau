import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The completion check of docs/CORE.md: no feature name in the core contracts
 * or the Electron entry. Words listed under KNOWN_DEBT are tracked leaks with
 * a reason; a new match anywhere fails.
 */
const FORBIDDEN: Array<{ label: string; test: RegExp }> = [
  { label: "checkpoint", test: /checkpoint/iu },
  { label: "git", test: /(^|[^a-z])git($|[^a-z])|[a-z]Git[A-Z]|Git[A-Z]/u },
  { label: "commit", test: /commit/iu },
  { label: "editor", test: /editor/iu },
  { label: "clone", test: /clone/iu },
  { label: "title generation", test: /titleGenerat|generateTitle|ThreadTitle|completeTitle/iu },
  { label: "tier", test: /(^|[^a-z])tier($|[^a-z])|Tier[A-Z]|[a-z]Tier/u },
  { label: "access", test: /access/iu },
  { label: "claude", test: /claude/iu },
];

const KNOWN_DEBT: Record<string, Record<string, string>> = {
  "src/shared/contracts.ts": {
    // Pi's own dialog kinds; `editor` is ctx.ui.editor, not an external editor.
    editor: "Pi dialog kind",
    // External editor ($EDITOR / Ctrl+G) prompt launch result
    ExternalEditorResult: "External editor prompt response contract",
    // Provenance metadata on ExtensionPackageSummary and DesktopExtensionBundle.
    commit: "Extension package provenance commit hash",
  },
  "src/main/index.ts": {},
};

function words(source: string): string[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/[^\n]*/gu, "");
  return [...new Set(stripped.match(/[A-Za-z][\w-]*/gu) ?? [])];
}

/** The host keeps thread and title handling; only the moved features are checked there. */
const HOST_RULES = new Set(["checkpoint", "git", "editor", "tier", "access", "claude"]);
/**
 * Modules that used to sit in core. They live in `kits/workspace/` now, so a
 * reappearing import would be a copy: `kits-boundary.test.ts` forbids the path,
 * this forbids the name.
 * (Redundant with CORE_MODULE_ALLOWLIST below, but kept for clarity.)
 */
const HOST_FORBIDDEN_IMPORTS = ["git-coordinator", "workspace-git", "workspace-kit-checkpoints", "pi-turn-checkpoint-extension", "turn-checkpoint-codec"];

/**
 * The module specifiers the core may import, one line per resolved file.
 * This is the deliberate act the boundary wants: a new module under `src/main`
 * is a new entry here, and a module that was moved out and renamed back in is
 * not. `test-support` is excluded from the walk, so harnesses are free.
 */
const CORE_MODULE_ALLOWLIST = new Set<string>([
  "./outbound-network.js", // Process-wide connection defaults for both host entry points.
  "./desktop-startup.js", "./compile-cache.js",
  "./event-loop-stalls.js", // Bounded host scheduling diagnostics, independent of runtime kits.
  "./host-preparation-queue.js", // Shared host admission for optional background preparation.
  "./persisted-transcript-reader-session.js", // SDK parsing isolated from live runtime initialization.
  "./branch-records.js", // Journal message and compaction records shared by live and persisted transcripts.
  "./indexed-transcript.js", // Shared turn/history index for bounded transcript page projection.
  "./linux-startup.js", // Chromium workarounds applied before asynchronous desktop startup.
  "./desktop-links.js",
  "./app-menu.js",   "./app-shell.js",   "./app-updates.js",
  // The `tau` command linked from Settings → General.
  "./command-line.js",
  // Tau or Tau Dev: every name two installed apps could share (K132).
  "./app-identity.js",
  // An AppImage without sandbox installing the .deb and restarting from it (K26).
  "./appimage-install.js",
  // Pi's tool search for the kits' deferred tools (W16).
  "./deferred-tools.js",
  "./pi-package-hiding.js",
  // A machine's host updating its own Tau, with or without a window (K103).
  "./release-feed.js",   "./host-updater.js",   "./update-installers.js",   "./attached-pi-session.js",   "./attached-runtime.js",
  "./attached-thread-backend.js",   "./backend-events.js",   "./bridge-snapshot.js",
  "./bundled-kits.js",   "./client-calls.js",   "./client-message-tracker.js",   "./client-tool-output.js",   "./client-turn-ledger.js",   "./compaction-record.js",
  "./cli-versions.js",   "./clone-source.js",   "./config-watcher.js",   "./configured-sampling.js",   "./dangling-tool-calls.js",   "./data-folder-lock.js",   "./dependency-loader.js",   "./desktop-extensions.js",
  "./extension-bundle-server.js",   "./extension-grants.js",   "./extension-installer.js",
  "./extension-grant-identity.js", // Package consent follows file content and signer.
  "./host-extension-service-commands.js", // Shared worker RPC declarations, decoders and typed dispatch.
  "./host-extension-process.js", // Restricted transport for installed packages.
  "./native-extension-grants.js", // Native package consent stays outside the renderer's host connection.
  "./extension-package-activation.js",   "./extension-packages.js",   "./extension-signature.js",
  "./extension-sources.js",   "./extension-ui-coordinator.js",   "./extension-ui.js",
  // The last build of each package half, with esbuild's errors (K112).
  "./package-builds.js",
  // Runtime context compaction and delivery of the prompts waiting for it.
  "./host-compaction.js",
  "./external-editor.js",   "./external-session-shells.js",   "./host-completion.js",   "./host-config.js",
  "./host-clients.js",   "./host-access.js",   "./host-connections.js",   "./client-device.js",   "./host-endpoints.js",   "./host-network.js",
  // Independent external-client credentials belong to host connection authority,
  // alongside device credentials; they never borrow a runtime or thread identity.
  "./external-mcp-authorization.js", "./external-mcp-policy.js",
  "./external-mcp-http.js", "./external-mcp-read-tools.js", // Scoped external HTTP identity and bounded host reads.
  // Thread control under a grant's execution ceiling, and the loopback listener for local clients (ADR 0046).
  "./external-mcp-control-tools.js", "./external-mcp-threads.js", "./external-mcp-serve.js", "./external-mcp-local.js",
  "./host-http-route.js", // Shared route dispatch before static/protocol HTTP fallback.
  // Bonjour through the system's responder while Local network is on (API 1.13.0).
  "./host-discovery.js",   "./host-discovery-windows.js",
  "./host-network-contributions.js",
  "./package-approval.js", // `services.reviewPackage` / `approvePackage`: a package folder checked and allowed (API 1.75.0).
  "./native-grant-ask.js", // The native package-grant dialog, with the dev-only answer seam.
  "./new-package.js", // `services.newPackage`: a package to start from in the global extension folder (API 1.75.0).
  "./own-packages.js", // The host's record of the packages `newPackage` wrote, next to the grants (ADR 0036, 2026-10-19).
  "./host-method-access.js",   "./host-pairing-terminal.js",   "./host-rate-limit.js",
  "./host-extension-errors.js",   "./host-extension-isolation.js",   "./host-extension-worker-protocol.js",
  "./host-extension-contracts.js", // Type-only extension services, backends and context.
  "./host-extension-hooks.js", // Ordered lifecycle, turn and project-fact collections.
  "./host-extensions.js",   "./host-idle-compaction.js",   "./host-invocation.js",   "./host-jobs.js",   "./host-lifecycle.js",   "./host-lifecycle-coordinator.js",
  // Connection-scoped browser resource transport and the host's OS TLS trust store.
  "./host-browser-resources.js", "./host-read-paths.js", "./host-system-certificates.js",
  "./public-thread-tools.js", // Runtime-neutral, bounded tool activity for an explicitly public audience.
  "./project-registration.js", // Refresh project facts and history without replacing a thread or its runtime.
  "./host-listen.js",   "./host-local-files.js",   "./host-log.js",   "./host-origin.js",
  "./host-messages.js",   "./host-methods.js",   "./host-ports.js",   "./host-publication.js",
  "./host-process-errors.js",   "./host-process-supervisor.js",   "./host-start.js",   "./host-shutdown.js",
  // The host as a system service of its machine, and keeping that machine awake (API 1.13.0).
  "./host-service.js",   "./host-service-units.js",   "./display-window.js",   "./display-number.js",   "./keep-awake.js",
  // Other machines this host's agents reach, with keys the owner's window handed over (ADR 0027).
  "./host-machines.js",
  // Routes the selected kit calls and topics to the indexed home machine (ADR 0030).
  "./machine-kit-route.js",
  "./host-machine-routing.js", // Extension-contributed policies; core owns only machine transport.
  "./host-command-handler.js", // Binds handlers to the shared protocol declarations.
  "./turn-events.js", // Runtime-neutral live turn state and publication.
  "./host-machine-pairing.js",
  // Host connectivity, pairing and signed bootstrap belong to core (CORE.md, ADRs 0025/0027).
  // These carry host protocol bytes and machine identity; no kit owns their lifetime.
  "./host-connect.js", "./connect-listener.js", "./connect-tunnel.js",
  "./managed-ssh.js", "./managed-host-release.js", "./wsl-host.js",
  // Host model configuration and runtime-aware system-prompt inspection.
  "./host-model-configuration.js",
  // How busy the machine is and what it could run, read when asked (plan H §4).
  "./host-resources.js",
  "./agent-scope.js", // Linux scopes for agent CLIs, terminals and Pi's bash (docs/CORE.md, memory pressure).
  "./owned-process.js", // Runtime-neutral cleanup of CLI subprocesses when the CLI or its owner exits.
  "./owned-shell.js", // Local shell execution belongs to the host, including background children.
  // Files those machines' agents send in pieces, taken once by a kit (plan-H).
  "./host-blobs.js",
  "./machine-prompt-attachments.js", // Generic prompt-content transport over core's authenticated blobs.
  "./host-push-coalescer.js",   "./host-push-log.js",   "./host-push-scope.js",   "./host-report.js",   "./host-text.js",   "./host-tls.js",   "./host-tls-trust.js",   "./host-token.js",   "./host-uplink.js",
  "./host-transcript.js",   "./host-transport-clients.js",   "./host-transport-electron.js",   "./host-transport-socket.js",
  "./host-power-state.js", // Native sleep/wake lifecycle of core's host connections.
  "./host-web-server.js",   "./image-clipboard.js",   "./image-preview.js",
  "./ipc-input.js",   "./lifecycle-queue.js",   "./linux-sandbox.js",   "./live-turn-state.js",
  "./kit-message-order.js", // A runtime kit's messages in the order they began, as the live view shows them.
  "./managed-workbench-source.js",   "./mcp-endpoint.js",   "./model-attribution.js",   "./model-completion.js",   "./model-login.js",   "./model-price-book.js",   "./models-config.js",   "./packaged-app.js",
  "./opencode-catalog.js",
  "./atomic-rename.js", // Replace-by-rename that survives a Windows scanner holding the target.
  "./editable-json.js", "./persisted-json.js",   "./persisted-transcript.js",   "./pi-bridge-client.js",
  "./persisted-transcript-reader.js", // Bounded persisted Pi history reads, owned by the host.
  "./secret-store.js", // OS-store leaf shared by host kits; no runtime access to values.
  "./pi-host-components.js",   "./pi-host-options.js",   "./pi-host-support.js",   "./pi-host.js",
  "./pi-kit-extensions.js",   "./pi-model-runtime.js",   "./pi-session-dir.js",   "./platform-process.js",   "./process-lock.js",
  "./project-facts-cache.js",   "./project-history.js",   "./project-icon.js",   "./icns.js",   "./remote-host-trust.js",
  "./prompt-attachments.js",   "./prompt-cache.js",   "./prompt-preparation.js",   "./resource-discovery-cache.js",
  "./request-receipts.js", // Runtime-neutral admission results for repeated client submissions.
  "./runtime-adapters.js",   "./runtime-catalogs.js",   "./runtime-tool-updates.js",   "./cli-install.js",   "./model-catalog.js",   "./runtime-prewarm.js",   "./runtime-resource-cache.js",
  // The host refreshes shared model metadata and suggests compatible upgrades across runtimes.
  "./catalog-text.js", "./model-directory.js", "./model-updates.js", "./model-successors.js",
  // The bundled Pi runtime can discover models from verified release data.
  "./pi-package-catalog.js", "./pi-release-data.js",
  "./runtime-instance-settings.js",   "./runtime-types.js",
  // Which runtimes may start work in a folder: the host's one gate (ADR 0033).
  "./runtime-gate.js",   "./runtime-versions.js",   "./self-signed-certificate.js",   "./session-entries.js",   "./session-events.js",
  "./session-headers.js", // The header-only session list kits read (sessions.list).
  "./session-import.js",   "./session-info-index.js",   "./session-lineage.js",   "./session-locks.js",   "./session-model-provider.js",   "./session-usage.js",
  // Pi sessions read without Pi's repairs on open, and the Pi CLI taking the same session locks (K13).
  "./session-read.js",   "./pi-session-lock-extension.js",
  "./shared-files.js",   "./shell-environment.js",   "./git-environment.js",   "./single-instance.js",   "./skill-expansion.js",   "./workspace-skills.js",   "./skill-invocation.js",   "./small-completion-model.js",
  "./startup-workspace.js",   "./system-prompt-resolver.js",   "./tau-runtime-owner.js",
  "./thread-activation.js",   "./thread-binding.js",   "./thread-index.js",   "./thread-projection.js",
  "./agent-session-control.js",   "./thread-runtime-backend.js",   "./thread-runtime-lifecycle.js",   "./thread-runtime.js",
  "./thread-runtimes.js",   "./runtime-switches.js",   "./prompt-image-files.js",   "./thread-trash.js",   "./tool-output-batcher.js",   "./transcript-cursor.js",
  "./runtime-conversations.js", // Read persisted handoff history and Pi segments without opening a runtime.
  "./turn-delivery.js",   "./turn-reconciliation.js",   "./turns-in-flight.js",   "./unavailable-thread-backend.js",
  "./queued-messages.js",   "./thread-stop.js",   "./quit-shortcut.js",   "./release-notes.js",   "./thread-limits.js",   "./turn-settlement.js",   "./provider-limits.js",
  "./user-themes.js",   "./workbench-build.js",
  "./workbench-reload-coordinator.js",   "./workbench-reloader.js",   "./workbench-source.js",
  // Lucide icons drawn as template images for native menus (K136).
  "./menu-icons.js",   "./menu-icon-set.js",
  "./window-attention.js",   "./window-context-menu.js",   "./window-extensions.js",   "./window-host.js",   "./workspace-identity.js",   "./workspace-watch.js",
  // Runtime-neutral helpers backends share (API 1.12.0), and files that go with an answer.
  "./turn-activity-store.js",   "./elicitation-form.js",   "./answer-attachments.js",   "./turn-attachments.js",   "./host-execution-policy.js",
  // What tokens cost: the user's prices, the runtime's, a subscription's value (API 1.12.0).
  "./usage-pricing.js",
  // Signing in from the window: the flows a kit runs and Pi's provider credentials (API 1.12.0).
  "./sign-in-flows.js",   "./model-auth.js",
  // The text of a backend's threads for a search index, answered as a delta (API 1.12.0).
  "./thread-texts.js",
  // The machines a window knows beside its own (ADR 0025, API 1.13.0).
  "./environment-catalog.js",   "./environment-methods.js",   "./environment-monitor.js",   "./environment-pairing.js",
  "./environment-session.js",   "./window-environments.js",
  // Threads of other machines a page looks in on, over the window's connection there (API 1.15.0).
  "./environment-thread-watch.js",
  // Test instances and benchmarks keep their windows from taking focus (TAU_NO_FOCUS).
  "./background-mode.js",
  // What a worker package's heap cap leaves out: its buffers, and the host process's memory limit.
  "./worker-memory-cap.js",
  // The host's start of each run, which every client times a thread's work from (API 1.27.0).
  "./thread-run-clock.js",
  "./thread-background-work.js", // Combines runtime and kit work in the thread's lifecycle.
  "./background-work-tools.js", // Runtime-neutral control of the thread's background capability.
]);

const CORE_ALLOWED_PACKAGES = new Set([
  "typebox", // Schemas for the runtime-neutral background control tool.
  "typebox/value", // Validate persisted external-client grants before authorizing calls.
  "@earendil-works/pi-ai",
  // Built-in endpoint data distinguishes provider overrides in the completion catalog.
  "@earendil-works/pi-ai/providers/all",
  "@earendil-works/pi-ai/providers/opencode",
  "@earendil-works/pi-ai/providers/opencode-go",
  // Tool arguments over MCP are checked the way Pi checks them.
  "@earendil-works/pi-ai/utils/validation",
  // The host's MCP endpoint (ADR 0022), loaded on its first request.
  "@modelcontextprotocol/sdk/server/index.js",
  "@modelcontextprotocol/sdk/server/streamableHttp.js",
  "@modelcontextprotocol/sdk/types.js",
  "@earendil-works/pi-coding-agent",
  "electron",
  "electron-updater",
  "esbuild",
  "tar", // Read provider JSON from a verified Pi archive in memory.
  "ws",
]);

/**
 * Whether a specifier may appear in a core module.
 *
 * A relative specifier inside `src/main` is checked against the allowlist, so a
 * renamed module reads as a violation rather than as a normal import - that is
 * the whole difference from matching forbidden words.
 */
function isAllowedCoreImport(specifier: string): boolean {
  if (specifier.startsWith("node:")) return true;
  if (CORE_ALLOWED_PACKAGES.has(specifier)) return true;
  // The shared layer is the contract core is allowed to depend on.
  if (specifier.startsWith("../shared/")) return true;
  if (specifier.startsWith("./")) return CORE_MODULE_ALLOWLIST.has(specifier);
  return false;
}

const IMPORT_PATTERN = /(?:^|\n)\s*(?:import|export)[\s\S]*?from\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/gu;

function extractImportSpecifiers(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(IMPORT_PATTERN)) {
    found.push(match[1] ?? match[2]);
  }
  return found;
}

function coreSourceFiles(): string[] {
  const found: string[] = [];
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory).sort()) {
      // Exclude test-support from core module checking
      if (name.startsWith(".") || name === "test-support") continue;
      const path = join(directory, name);
      if (statSync(path).isDirectory()) {
        walk(path);
      } else if (/\.[cm]?[jt]sx?$/u.test(name) && !name.includes(".test.")) {
        found.push(path);
      }
    }
  };
  walk("src/main");
  return found;
}

describe("core boundary", () => {
  it("machine routing carries no bundled kit identifiers or shell bookkeeping", () => {
    const source = readFileSync("src/main/machine-kit-route.ts", "utf8");
    expect(source).not.toMatch(/tau\.(?:workspace|files|terminal|review)|shellMachine|terminalLists/u);
  });
  it.each(["src/main/pi-host.ts", "src/main/pi-host-components.ts", "src/main/host-publication.ts", "src/main/host-report.ts", "src/main/host-lifecycle-coordinator.ts", "src/main/thread-activation.ts"])("%s names no moved feature and imports no feature module", (file) => {
    const source = readFileSync(file, "utf8");
    const offenders = words(source).filter((word) => FORBIDDEN.some((rule) => HOST_RULES.has(rule.label) && rule.test.test(word)));
    expect(offenders).toEqual([]);
    // Redundant with allowlist check below, but kept for clarity.
    const imports = HOST_FORBIDDEN_IMPORTS.filter((name) => source.includes(`./${name}.js`) || source.includes(`/${name}.js`));
    expect(imports).toEqual([]);
  });

  it("core modules import only allowed dependencies", () => {
    const violations: string[] = [];
    for (const file of coreSourceFiles()) {
      const source = readFileSync(file, "utf8");
      const specifiers = extractImportSpecifiers(source);
      for (const specifier of specifiers) {
        if (!isAllowedCoreImport(specifier)) {
          violations.push(`${file}: imports "${specifier}" (not in allowlist)`);
        }
      }
    }
    if (violations.length > 0) {
      const message = [
        "Core modules import forbidden dependencies.",
        "If adding a new core file, add its specifier to CORE_MODULE_ALLOWLIST deliberately.",
        "Violations:",
        ...violations,
      ].join("\n  ");
      expect.fail(message);
    }
    expect(violations).toEqual([]);
  });

  // The counter-proof ticket 19 asked for, kept as a test instead of a one-off
  // edit: a module that was moved out and renamed back in must read as a
  // violation without any forbidden word being involved.
  it("rejects a relative module that is not in the allowlist", () => {
    expect(isAllowedCoreImport("./pi-host.js")).toBe(true);
    expect(isAllowedCoreImport("./vcs-bridge.js")).toBe(false);
    expect(isAllowedCoreImport("./git-coordinator.js")).toBe(false);
    // A new third-party dependency is a decision too.
    expect(isAllowedCoreImport("lodash")).toBe(false);
    expect(isAllowedCoreImport("@earendil-works/pi-coding-agent")).toBe(true);
  });

  it("src/ has no extensions directory: a kit lives under kits/", () => {
    const found: string[] = [];
    const walk = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (entry.name === "extensions") found.push(join(directory, entry.name));
        else walk(join(directory, entry.name));
      }
    };
    walk("src");
    expect(found).toEqual([]);
  });

  // A kit owns the words it sends a model. Core carried a second copy of the
  // title prompt until it stopped titling threads itself; this catches a third.
  it("no core module carries a kit's model prompt", () => {
    // Assembled so this file is not itself a copy of the phrase it forbids.
    const phrase = ["coding-thread", "title"].join(" ");
    const found: string[] = [];
    const walk = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.tsx?$/u.test(entry.name) && readFileSync(path, "utf8").includes(phrase)) found.push(path);
      }
    };
    walk("src");
    expect(found).toEqual([]);
  });

  // The two core files only shrink. Raise a ceiling deliberately, in the same
  // change that explains why the core had to grow.
  for (const [file, ceiling] of Object.entries({ "src/main/pi-host.ts": 2_080, "src/renderer/App.tsx": 700 })) {
    it(`${file} stays under ${ceiling} lines`, () => {
      expect(readFileSync(file, "utf8").split("\n").length).toBeLessThanOrEqual(ceiling);
    });
  }

  for (const [file, debt] of Object.entries(KNOWN_DEBT)) {
    it(`${file} names no feature outside the known debt`, () => {
      const offenders = words(readFileSync(file, "utf8"))
        .filter((word) => !(word in debt))
        .filter((word) => FORBIDDEN.some((rule) => rule.test.test(word)));
      expect(offenders).toEqual([]);
      // Debt that no longer exists should leave the list.
      const stale = Object.keys(debt).filter((word) => !readFileSync(file, "utf8").includes(word));
      expect(stale).toEqual([]);
    });
  }
});
