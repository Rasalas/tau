import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { renameReplacing } from "../_shared/atomic-rename.js";
import { geminiConfigDirectory } from "./mcp.js";

/**
 * A private Google home for the ACP server, under Tau's own state folder.
 * The server keeps its token there itself; Tau never reads or copies a
 * credential. Keyring sign-ins have no token file.
 */
export interface AntigravityProfile {
  geminiHome: string;
  acpDirectory: string;
  /** Where the server stores its OAuth token; Tau only knows the path. */
  tokenPath: string;
  settingsPath: string;
}

export type AntigravityAuthMethod = "oauth-personal" | "gemini-api-key" | "agent-platform";

/** The skill folders Antigravity reads, relative to a Gemini home. */
const SKILL_DIRECTORIES = ["config/skills", "antigravity-cli/skills"] as const;

/**
 * Points the private home's skill folders at the user's real ones. The agent
 * runs with a `GEMINI_HOME` of Tau's own, so without these links the skills
 * the user wrote would exist everywhere but here. Best effort: a missing
 * source or a filesystem without symlinks simply means no link.
 */
export async function linkUserSkills(profile: AntigravityProfile, geminiDir: string = geminiConfigDirectory()): Promise<string[]> {
  const linked: string[] = [];
  for (const relative of SKILL_DIRECTORIES) {
    const target = join(geminiDir, relative);
    const link = join(profile.geminiHome, relative);
    try {
      if ((await lstat(target)).isDirectory() !== true) continue;
    } catch {
      continue;
    }
    try {
      const existing = await lstat(link).catch(() => undefined);
      if (existing?.isSymbolicLink()) {
        if (await readlink(link) === target) { linked.push(relative); continue; }
        await rm(link);
      } else if (existing) {
        // Something real is in the way; never replace a directory the agent may own.
        continue;
      }
      await mkdir(join(link, ".."), { recursive: true, mode: 0o700 });
      await symlink(target, link, process.platform === "win32" ? "junction" : "dir");
      linked.push(relative);
    } catch {
      // A link Tau cannot make is not worth failing a thread over.
    }
  }
  return linked;
}

/** Where the agent keeps its Google token in Tau's profile; Tau only checks that it exists. */
export function profileTokenPath(stateDir: string): string {
  return join(stateDir, "profile", "antigravity-acp", "antigravity-oauth-token");
}

export function profilePaths(stateDir: string): AntigravityProfile {
  const geminiHome = join(stateDir, "profile");
  const acpDirectory = join(geminiHome, "antigravity-acp");
  return { geminiHome, acpDirectory, tokenPath: profileTokenPath(stateDir), settingsPath: join(acpDirectory, "settings.json") };
}

/** Each CLI process must see a complete settings file even when several threads start together. */
export async function writeSettings(file: string, value: unknown): Promise<void> {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx" });
    await renameReplacing(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function prepareProfile(stateDir: string, authMethod: AntigravityAuthMethod = "oauth-personal", gcp: { project?: string; location?: string } = {}): Promise<AntigravityProfile> {
  const profile = profilePaths(stateDir);
  const { geminiHome, acpDirectory, settingsPath } = profile;
  await mkdir(acpDirectory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    await chmod(geminiHome, 0o700).catch(() => undefined);
    await chmod(acpDirectory, 0o700).catch(() => undefined);
  }
  // The chosen method and Agent Platform project contain no credential.
  const project = { ...(gcp.project ? { project: gcp.project } : {}), ...(gcp.location ? { location: gcp.location } : {}) };
  await writeSettings(settingsPath, { auth: { type: authMethod }, ...(Object.keys(project).length ? { gcp: project } : {}) });
  return profile;
}

const REMOVED_KEYS = new Set([
  "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION", "GOOGLE_CLOUD_QUOTA_PROJECT", "GOOGLE_GENAI_USE_VERTEXAI", "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT", "AGY_ACP_CCPA_PROJECT", "AGY_ACP_ENABLE_OAUTH", "GEMINI_HOME",
  "AGY_CLI_DISABLE_AUTO_UPDATE", "AGY_ADC_AUTH", "GOOGLE_GEMINI_BASE_URL", "AGY_ACP_FORCE_FILE_STORAGE", "ANTIGRAVITY_HARNESS_PATH", "BROWSER", "PYTHONUNBUFFERED", "ELECTRON_RUN_AS_NODE",
]);

/** Also used when checking a PATH binary before the user chooses a sign-in. */
export function cliEnvironment(base: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || REMOVED_KEYS.has(key.toUpperCase())) continue;
    env[key] = value;
  }
  env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  return env;
}

/** Pass only the credentials required for the chosen method. */
export function agentEnvironment(base: NodeJS.ProcessEnv, profile: AntigravityProfile, credentials: Readonly<Record<string, string>> = {}): Record<string, string> {
  return {
    ...cliEnvironment(base),
    ...credentials,
    GEMINI_HOME: profile.geminiHome,
    AGY_ACP_FORCE_FILE_STORAGE: "1",
  };
}

/** The CLI joins the data directory under gemini-dir. Keep the existing ACP conversations. */
export function acpArguments(profile: AntigravityProfile): string[] {
  return ["acp", "--gemini-dir", profile.geminiHome, "--app-data-dir", "antigravity-acp"];
}
