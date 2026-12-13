import { Suspense, lazy, useCallback, useEffect, useState, useRef, type ComponentProps } from "react";
import { Download } from "lucide-react";
import { Button, SettingRow, SettingsState, Switch, TextField, loadRuntimeInstanceUi, loadSignInUi, useWorkbenchShell, type DesktopExtension, type HostExtensionClient, type SettingsPageProps, type WorkbenchActions } from "tau";
import { CustomModelsSetting } from "../_acp/custom-models-setting.js";
import { ANTIGRAVITY_BACKEND_KIND, ANTIGRAVITY_HOST_EXTENSION_ID, ANTIGRAVITY_INSTALL_EVENT, type AntigravityInstallEvent } from "./protocol.js";

const SignIn = lazy(() => loadSignInUi().then((module) => ({ default: module.SignInSetup })));
const CommandRow = lazy(() => loadRuntimeInstanceUi().then((module) => ({ default: module.RuntimeCommandRow })));
const CardBadge = lazy(() => loadRuntimeInstanceUi().then((module) => ({ default: module.ProviderCardBadgeReport })));
type ProviderCardBadge = NonNullable<ComponentProps<typeof CardBadge>["badge"]>;

function useShellActions(): WorkbenchActions | undefined {
  try {
    return useWorkbenchShell().actions;
  } catch {
    return undefined;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface AntigravityStatusReport {
  installed: boolean;
  /** The server's path when one was named, and by whom; absent for Tau's own install or the PATH. */
  command?: string;
  commandSource?: "env" | "setting";
  source?: "override" | "managed" | "path";
  version?: string;
  path?: string;
  signedIn?: boolean;
  limitsEnabled?: boolean;
  authMethod?: string;
  gcpProject?: string;
  gcpLocation?: string;
  available?: string;
  mcpServers?: string[];
  models?: number;
  message?: string;
}

const SOURCE_LABELS: Record<string, string> = {
  managed: "downloaded by Tau",
  override: "the path set below",
  path: "found on your PATH",
};

function installLabel(event: AntigravityInstallEvent | undefined): string | undefined {
  if (!event) return undefined;
  if (event.phase === "downloading") {
    const total = event.totalBytes ?? 0;
    const done = event.downloadedBytes ?? 0;
    const percent = total > 0 ? Math.floor((done / total) * 100) : 0;
    return `Downloading ${percent}% (${Math.round(done / (1024 * 1024))} of ${Math.round(total / (1024 * 1024))} MB)`;
  }
  if (event.phase === "extracting") return "Extracting…";
  if (event.phase === "verifying") return "Verifying…";
  return event.message;
}

/** The element ids of the card's rows. */
export const ROWS = {
  runtime: "setting-antigravity-runtime",
  account: "setting-antigravity-account",
  limits: "setting-antigravity-limits",
  project: "setting-antigravity-gcp-project",
  location: "setting-antigravity-gcp-location",
  configuration: "setting-antigravity-configuration",
  customModels: "setting-antigravity-custom-models",
  executable: "setting-antigravity-executable",
} as const;

/** What the Settings search finds on the card. */
export const SEARCH_ROWS = [
  { id: ROWS.customModels, label: "Custom models", keywords: ["model ID", "gateway"] },
  { id: ROWS.runtime, label: "Antigravity runtime", keywords: ["antigravity", "install", "update", "version", "agy", "acp", "download"] },
  { id: ROWS.account, label: "Antigravity sign-in", keywords: ["google", "sign in", "sign out", "login", "gemini", "api key"] },
  { id: ROWS.limits, label: "Antigravity plan limits", keywords: ["usage", "quota", "agy", "allowance"] },
  { id: ROWS.project, label: "Google Cloud project", keywords: ["gcp", "gemini enterprise", "agent platform", "vertex"] },
  { id: ROWS.location, label: "Google Cloud location", keywords: ["gcp", "region", "us-central1"] },
  { id: ROWS.configuration, label: "Antigravity configuration", keywords: ["gemini", "skills", "mcp", "servers", "~/.gemini"] },
  { id: ROWS.executable, label: "Antigravity CLI executable", keywords: ["agy", "acp", "path", "command"] },
];

/** The word the card's head shows for the runtime. */
function runtimeBadge(status: AntigravityStatusReport | undefined, outdated: boolean): ProviderCardBadge | undefined {
  if (!status) return undefined;
  if (status.installed) return outdated ? { label: "Update available", tone: "neutral" } : { label: "Installed", tone: "success" };
  return status.available === undefined ? { label: "Not available", tone: "neutral" } : { label: "Not installed", tone: "warn" };
}

/** Antigravity's card on the Providers page: where the runtime comes from, whether it is signed in, and what of the user's own configuration reaches it. */
export function AntigravityProviderCard({ onNotify, host }: SettingsPageProps & { host: HostExtensionClient }) {
  const [status, setStatus] = useState<AntigravityStatusReport>();
  const [busy, setBusy] = useState<"install" | "limits">();
  const actions = useShellActions();
  const [progress, setProgress] = useState<AntigravityInstallEvent>();
  const [error, setError] = useState<string>();

  const request = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++request.current;
    try {
      const next = await host.invoke("status") as AntigravityStatusReport;
      if (request.current === id) setStatus(next);
    } catch (failure) {
      if (request.current === id) setError(errorMessage(failure));
    }
  }, [host]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => host.onEvent(ANTIGRAVITY_INSTALL_EVENT, (payload) => setProgress(payload as AntigravityInstallEvent)), [host]);

  const saveCommand = async (command: string) => {
    setError(undefined);
    try {
      await host.invoke("set-command", { command });
      onNotify(command ? `Antigravity runs from ${command}.` : "Antigravity uses the first compatible agy on PATH or Tau’s copy.");
      await refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };

  const saveProject = async (gcpProject: string, gcpLocation: string) => {
    setError(undefined);
    try {
      await host.invoke("set-sign-in", { gcpProject, gcpLocation });
      await refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };

  const run = async (command: "install", done: string) => {
    setBusy(command);
    setError(undefined);
    setProgress(undefined);
    try {
      await host.invoke(command);
      onNotify(done);
      await refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(undefined);
    }
  };

  const setLimits = async (enabled: boolean) => {
    setBusy("limits");
    setError(undefined);
    try {
      await host.invoke("set-limits", { enabled });
      await refresh();
      onNotify(enabled ? "Open Usage and refresh to see Antigravity limits." : "Antigravity limit checks are off.");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(undefined);
    }
  };

  const installed = status?.installed === true;
  const outdated = installed && status?.source === "managed" && status.available !== undefined && status.version !== status.available;
  const label = installLabel(progress);
  const project = status?.gcpProject ?? "";
  const location = status?.gcpLocation ?? "";
  const waiting = status ? undefined : "Waiting for Antigravity on the machine to answer.";

  return (
    <Suspense fallback={<SettingsState kind="loading" rows={3} title="Loading Antigravity" />}>
      <CardBadge source="program" badge={runtimeBadge(status, outdated)} />
      <SettingRow
        id={ROWS.runtime}
        title="Antigravity CLI"
        help="Tau runs Google’s agy acp. It checks the size and SHA-256 of managed downloads. Google’s CLI handles sign-in and keeps the credentials."
        description={!status ? error ? "Tau could not ask Antigravity on the machine." : "Checking…"
          : installed ? <>{status.version ? `${status.version} · ` : ""}{SOURCE_LABELS[status.source ?? ""] ?? status.source}{status.path ? <> · <code>{status.path}</code></> : null}</>
            : status.available === undefined ? "Google publishes no Antigravity runtime for this platform."
              : status.message ?? "Install it to open Antigravity threads."}
        status={(busy === "install" && label) || error ? <>
          {busy === "install" && label ? <p className="antigravity-progress" role="status">{label}</p> : null}
          {error ? <p className="antigravity-error" role="alert">{error}</p> : null}
        </> : undefined}
        control={status?.available && !status.command && (!installed || outdated) ? (
          <Button icon={<Download size={13} aria-hidden />} busy={busy === "install"} onClick={() => void run("install", "Antigravity is installed.")}>
            {busy === "install" ? "Installing…" : installed ? `Update to ${status.available}` : `Install ${status.available}`}
          </Button>
        ) : undefined}
      />
      <SignIn
        host={host}
        program="Antigravity"
        heading="Sign-in"
        rowId={ROWS.account}
        openExternal={(url) => actions ? actions.openExternal(url) : void window.open(url, "_blank", "noopener")}
        copyText={(text) => actions?.copyText(text) ?? navigator.clipboard.writeText(text)}
        onNotify={onNotify}
        onReport={() => void refresh()}
      />
      <SettingRow
        id={ROWS.limits}
        title="Show plan limits"
        description="Allow Usage and the sidebar to refresh model allowances with agy usage. Google’s CLI checks your plan without sending a prompt."
        disabledReason={busy === "limits" ? "Saving…" : status?.limitsEnabled || (installed && status?.signedIn && status.authMethod === "oauth-personal") ? undefined : "Sign in with Google to see plan limits."}
        control={<Switch label="Show Antigravity plan limits" checked={status?.limitsEnabled === true} onChange={(enabled) => void setLimits(enabled)} />}
      />
      <SettingRow
        id={ROWS.project}
        title="Google Cloud project"
        description="Agent Platform uses your project and region with application default credentials."
        disabledReason={waiting}
        control={<TextField label="Google Cloud project" mono width="md" value={project} placeholder="e.g. acme-dev" onCommit={(next) => void saveProject(next.trim(), location)} />}
      />
      <SettingRow
        id={ROWS.location}
        title="Google Cloud location"
        description="The region of that project."
        disabledReason={waiting}
        control={<TextField label="Google Cloud location" mono width="md" value={location} placeholder="e.g. us-central1" onCommit={(next) => void saveProject(project, next.trim())} />}
      />
      <SettingRow
        id={ROWS.configuration}
        title="Your configuration"
        help="Tau gives agy a separate conversation directory and shares your skills and MCP servers from ~/.gemini."
        description={`Your skills and MCP servers reach the agent. MCP servers: ${status?.mcpServers?.length ? status.mcpServers.join(", ") : "none configured"}.`}
      />
      <CustomModelsSetting extensionId={ANTIGRAVITY_HOST_EXTENSION_ID} id={ROWS.customModels} />
      <CommandRow
        id={ROWS.executable}
        program="Antigravity CLI"
        variable="TAU_ANTIGRAVITY_ACP_COMMAND"
        known={status !== undefined}
        {...(status?.command ? { command: status.command } : {})}
        {...(status?.commandSource ? { source: status.commandSource } : {})}
        placeholder="Automatic"
        description="Choose Google's agy executable (1.5.22 or later). Leave empty to prefer agy on PATH, then Tau’s copy."
        onSave={saveCommand}
      />
    </Suspense>
  );
}

export const antigravityExtension: DesktopExtension = {
  id: ANTIGRAVITY_HOST_EXTENSION_ID,
  name: "Antigravity",
  activate(plugin) {
    return plugin.registerSettingsPage({
      id: "antigravity.settings",
      label: "Antigravity",
      profiles: ["desktop", "web"],
      runtime: ANTIGRAVITY_BACKEND_KIND,
      order: 27,
      rows: SEARCH_ROWS,
      runtimeRows: { program: ROWS.runtime },
      Component: (props: SettingsPageProps) => <AntigravityProviderCard {...props} host={plugin.host} />,
    });
  },
};

export default antigravityExtension;
