import { randomUUID } from "node:crypto";
import { signInWithGoogle } from "./cli-login.js";
import { createQuotaReader, readQuota } from "./limits.js";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { HostCommandError, THREAD_TEXTS_COMMAND, TurnActivityStore, registerSignIn, type HostBackendThreadRecord, type HostExtension, type HostExtensionServices, type HostRuntimeBackendProvider } from "tau/host-extension";
import { customModelIds, withCustomModels } from "../_acp/custom-models.js";
import { importHome } from "../_acp/history-import.js";
import { AntigravitySession } from "./acp-session.js";
import { CommandOverride } from "./command-override.js";
import { installAntigravity, resolveAntigravity, type AntigravityExecutable } from "./install.js";
import { geminiConfigDirectory, readMcpServers, withTauServer, type AcpMcpServer } from "./mcp.js";
import { linkUserSkills, prepareProfile, profilePaths, type AntigravityAuthMethod, type AntigravityProfile } from "./profile.js";
import { ANTIGRAVITY_BACKEND_KIND, ANTIGRAVITY_HOST_EXTENSION_ID, ANTIGRAVITY_INSTALL_EVENT, ONBOARDING_KIT_ID, SEARCH_KIT_ID, USAGE_KIT_ID } from "./protocol.js";
import { ANTIGRAVITY_RELEASE_VERSION, releaseAssetFor } from "./release.js";
import { createAntigravityRuntimeAdapter } from "./runtime-adapter.js";
import { AntigravitySessionStore } from "./session-store.js";
import { AntigravitySignInSettings, METHOD_LABELS, antigravityAccount, antigravitySignInMethods, credentialEnvironment, methodProblem, usesBrowser } from "./sign-in.js";
import { AntigravityThreadRuntimeBackend, antigravityModelProvider, antigravityUsageOrigin, type AntigravitySessionInput, type AntigravitySessionLike } from "./thread-backend.js";
import { registerSessionDatabase } from "../_shared/session-database.js";

export { ANTIGRAVITY_BACKEND_KIND, ANTIGRAVITY_HOST_EXTENSION_ID };

export interface AntigravityHostExtensionOptions {
  /** Opens a session (tests script one); the real one spawns Google's ACP server. */
  openSession?(input: AntigravitySessionInput & { executable: AntigravityExecutable; profile: AntigravityProfile; mcpServers: readonly AcpMcpServer[]; customModels: readonly string[] }): Promise<AntigravitySessionLike>;
  sessionsDir?: string;
  clientVersion?: string;
  platform?: string;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  /** The user's own Gemini configuration, read for MCP servers and skills; `~/.gemini` otherwise. */
  geminiDir?: string;
}

export const ANTIGRAVITY_COMMAND_VARIABLE = "TAU_ANTIGRAVITY_ACP_COMMAND";

/**
 * Gemini through Google's own agent (ADR 0005): threads of this kind drive
 * the Antigravity ACP server, signed in with the user's Google account inside
 * that server, and persist in Tau's app data. Nothing here impersonates a
 * Google client; the binary is Google's, downloaded from Google.
 */
export function createAntigravityHostExtension(options: AntigravityHostExtensionOptions = {}): HostExtension {
  return {
    id: ANTIGRAVITY_HOST_EXTENSION_ID,
    name: "Antigravity",
    permissions: ["process", "sessions", "runtime:extend", "network"],
    activate(context) {
      const services: HostExtensionServices = context.services;
      const env = options.env ?? process.env;
      const customModels = async () => customModelIds((await services.settings?.())?.values.customModels);
      const platform = options.platform ?? process.platform;
      const arch = options.arch ?? process.arch;
      const geminiDir = options.geminiDir ?? geminiConfigDirectory();
      const adapter = createAntigravityRuntimeAdapter();
      const storePath = AntigravitySessionStore.defaultPath(options.sessionsDir ?? services.sessionsDir);
      const store = new AntigravitySessionStore({ filePath: storePath });
      registerSessionDatabase(context, store.database);
      const activity = new TurnActivityStore({ directory: join(dirname(storePath), "antigravity-activity") });
      const override = new CommandOverride(join(services.stateDir, "settings.json"), ANTIGRAVITY_COMMAND_VARIABLE, env);
      const resolveExecutable = (command = override.current()?.command) => resolveAntigravity({ override: command, stateDir: services.stateDir, platform, arch, findCommand: services.findCommand });
      const signInSettings = new AntigravitySignInSettings(join(services.stateDir, "sign-in.json"));
      const paths = profilePaths(services.stateDir);
      const accountNow = () => antigravityAccount(signInSettings.current, existsSync(paths.tokenPath), env);
      let loginRevision = 0;
      const requireLogin = () => {
        if (!accountNow().signedIn) throw new Error("Sign in to Antigravity in Settings → Runtimes before continuing.");
        return loginRevision;
      };
      const quota = createQuotaReader(async (signal) => {
        const executable = await resolveExecutable();
        signal.throwIfAborted();
        services.noteSubprocess();
        const windows = await readQuota(executable.executablePath, paths, env, existsSync(paths.tokenPath), signal);
        if (windows === null && !signal.aborted) {
          await signInSettings.save({ limitsId: undefined });
          await signIn.publish();
        }
        return windows;
      });
      const availableModels = async () => withCustomModels((await store.listModels()).map((model) => ({ id: model.value, name: model.name, efforts: model.efforts ?? [] })), await customModels());

      /** The private home the agent runs in, with the user's own skills linked into it. */
      const prepare = async (choice = signInSettings.current): Promise<AntigravityProfile> => {
        const profile = await prepareProfile(services.stateDir, choice.method, { ...(choice.gcpProject ? { project: choice.gcpProject } : {}), ...(choice.gcpLocation ? { location: choice.gcpLocation } : {}) });
        const linked = await linkUserSkills(profile, geminiDir);
        if (linked.length > 0) services.log("antigravity.skills", linked.join(", "));
        return profile;
      };

      const openSession = async (input: AntigravitySessionInput): Promise<AntigravitySessionLike> => {
        const executable = await resolveExecutable();
        const choice = { ...signInSettings.current, ...(input.method ? { method: input.method } : {}) };
        const problem = methodProblem(choice.method, choice, env);
        if (input.authenticate !== false && problem) throw new Error(problem);
        const profile = await prepare(choice);
        // A sign-out starts no session, so it has no thread to reach Tau's tools for.
        const tau = input.authenticate === false || input.method ? undefined : await services.mcp.connect({ sessionId: input.threadId, cwd: input.cwd, nativeCapabilities: ["background-work"] }).catch(() => undefined);
        const mcpServers = withTauServer(await readMcpServers(geminiDir), tau);
        const models = await customModels();
        if (options.openSession) return options.openSession({ ...input, executable, profile, mcpServers, customModels: models });
        if (mcpServers.length > 0) services.log("antigravity.mcp", mcpServers.map((server) => server.name).join(", "));
        services.noteSubprocess();
        return AntigravitySession.open({
          executable,
          profile,
          cwd: input.cwd,
          baseEnv: env,
          clientVersion: options.clientVersion ?? "0.0.0",
          customModels: models,
          mcpServers,
          authMethod: choice.method,
          credentials: credentialEnvironment(env, choice),
          ...(input.signal ? { signal: input.signal } : {}),
          ...(input.authenticate === false ? { authenticate: false } : {}),
          onUpdate: input.onUpdate,
          onPermission: input.onPermission,
          ...(input.onElicitation ? { onElicitation: input.onElicitation } : {}),
          onExit: input.onExit,
        });
      };

      /** A thread's shell; the account's model names tell whose model it ran on. */
      const record = (entry: Awaited<ReturnType<AntigravitySessionStore["list"]>>[number] & { messageCount?: number }, names: ReadonlyMap<string, string>): HostBackendThreadRecord => {
        const model = entry.model ?? entry.observedModel;
        const name = model ? names.get(model) : undefined;
        const usage = store.talliesOf(entry.tauThreadId, antigravityUsageOrigin);
        return {
          threadId: entry.tauThreadId,
          cwd: entry.cwd,
          ...(entry.title ? { title: entry.title } : {}),
          ...(entry.createdAt !== undefined ? { createdAt: entry.createdAt } : {}),
          updatedAt: entry.updatedAt,
          messages: entry.messages,
          ...(entry.messageCount !== undefined ? { messageCount: entry.messageCount } : {}),
          ...(model ? { model: { provider: antigravityModelProvider({ id: model, ...(name ? { name } : {}) }), id: model } } : {}),
          ...(usage.length ? { usage } : {}),
        };
      };
      const modelNames = async () => new Map((await store.listModels()).map((model) => [model.value, model.name] as const));

      const provider: HostRuntimeBackendProvider = {
        kind: ANTIGRAVITY_BACKEND_KIND,
        label: "Antigravity",
        order: 30,
        adapter,
        modelProvider: "google",
        homeProviders: ["google"],
        // A Google sign-in is Google's plan, whichever maker's model it runs.
        ownPlan: true,
        listThreads: async () => {
          const names = await modelNames();
          return (await store.listMetadata()).map((entry) => record(entry, names));
        },
        removeThread: async (threadId) => {
          const taken = await store.take(threadId);
          const tools = await activity.take(threadId);
          return taken && tools ? { ...taken, activity: tools } : taken;
        },
        restoreThread: async (threadId, value) => {
          await store.put(threadId, value);
          await activity.put(threadId, (value as { activity?: unknown } | undefined)?.activity);
        },
        lookup: async (threadId) => {
          const entry = await store.get(threadId);
          return entry ? record(entry, await modelNames()) : undefined;
        },
        open: async (threadId, cwd, { resume }, thread) => {
          await resolveExecutable();
          const backend = new AntigravityThreadRuntimeBackend(threadId, cwd, {
            adapter,
            store,
            activity,
            openSession,
            requireLogin,
            onLoginRequired: async (revision) => {
              if (revision !== loginRevision || !usesBrowser(signInSettings.current.method)) return;
              quota.cancel();
              await signInSettings.save({ loginRequired: true, keyringSignIn: false, limitsId: undefined });
              refreshBackend();
              await signIn.publish();
            },
            cachedModels: async () => (await availableModels()).map((model) => ({ value: model.id, name: model.name, efforts: model.efforts })),
            onModels: (models) => void store.setModels(models).then((changed) => {
              if (changed) thread.onCatalogChanged?.();
            }).catch((error: unknown) => services.log("antigravity.catalog-failed", error instanceof Error ? error.message : String(error))),
            projectName: thread.projectName,
            branch: thread.projectLabel,
            permissionLevel: thread.permissionLevel,
            ...(thread.executionPolicy ? { executionPolicy: thread.executionPolicy } : {}),
            onMessage: thread.onMessage,
            onEvent: thread.onEvent,
            onBackgroundEnded: (text) => { void services.sessions.send?.(threadId, text, { delivery: "queue", wake: { source: "background", label: "Native background task ended" } }).catch((error: unknown) => services.log("background.wake-failed", error instanceof Error ? error.message : String(error))); },
            ask: thread.ask,
            cancelPrompts: thread.cancelPrompts,
            ...(thread.priceUsage ? { priceUsage: thread.priceUsage } : {}),
            // A Google sign-in is a plan (or its free tier); a key is billed per token.
            billing: () => (usesBrowser(signInSettings.current.method) ? "subscription" : "api-key"),
          });
          await backend.start(resume ? "resume" : "create");
          return backend;
        },
        composerCommands: () => [],
        // The server names its models only in a session; a draft offers the ones the last session named.
        newThreadCatalog: async () => {
          try {
            await resolveExecutable();
          } catch (error) {
            return { models: [], thinkingLevels: {}, status: "not-installed", note: error instanceof Error ? error.message : String(error) };
          }
          const account = accountNow();
          if (!account.signedIn) return { models: [], thinkingLevels: {}, status: "sign-in-required", note: account.detail ?? "Sign in with Google or configure an API key to use Antigravity." };
          const available = await availableModels();
          const models = available.map((model) => ({ provider: antigravityModelProvider(model), id: model.id, name: model.name.trim() || model.id }));
          const thinkingLevels = Object.fromEntries(available.filter((model) => model.efforts.length).map((model) => [model.id, ["default", ...model.efforts]]));
          return models.length > 0
            ? { models, thinkingLevels }
            : { models: [], thinkingLevels: {}, note: "Antigravity names its models once a thread has started; choose one then." };
        },
        // Tau installs the release it pins; one on the PATH or named by the override is the user's to keep current.
        version: async () => {
          const executable = await resolveExecutable().catch(() => undefined);
          if (!executable) return undefined;
          const managed = executable.source === "managed" && releaseAssetFor(platform, arch) !== undefined;
          return {
            tool: "Antigravity",
            ...(executable.version ? { installed: executable.version } : {}),
            ...(managed ? { latest: ANTIGRAVITY_RELEASE_VERSION, updateCommand: "Settings → Runtimes → Antigravity → Update" } : {}),
          };
        },
      };

      let unregister = services.registerRuntimeBackend(provider);
      const refreshBackend = () => {
        loginRevision++;
        unregister();
        unregister = services.registerRuntimeBackend(provider);
      };

      context.registerCommand("status", async () => {
        const release = releaseAssetFor(platform, arch);
        const available = release ? ANTIGRAVITY_RELEASE_VERSION : undefined;
        const chosen = override.current();
        const command = chosen ? { command: chosen.command, commandSource: chosen.source } : {};
        try {
          const executable = await resolveExecutable();
          const choice = signInSettings.current;
          const account = accountNow();
          return {
            kind: ANTIGRAVITY_BACKEND_KIND,
            ...command,
            installed: true,
            source: executable.source,
            version: executable.version,
            path: executable.executablePath,
            signedIn: account.signedIn,
            authMethod: choice.method,
            limitsEnabled: Boolean(choice.limitsId),
            ...(choice.gcpProject ? { gcpProject: choice.gcpProject } : {}),
            ...(choice.gcpLocation ? { gcpLocation: choice.gcpLocation } : {}),
            ...(account.signedIn && account.label ? { account: account.label } : {}),
            available,
            mcpServers: (await readMcpServers(geminiDir)).map((server) => server.name),
            models: (await store.listModels()).length,
          };
        } catch (error) {
          return { kind: ANTIGRAVITY_BACKEND_KIND, ...command, installed: false, limitsEnabled: Boolean(signInSettings.current.limitsId), available, message: error instanceof Error ? error.message : String(error) };
        }
      }, { access: "read" });
      // An empty override restores PATH discovery and the managed fallback.
      context.registerCommand("set-command", async (input) => {
        const requested = typeof (input as { command?: unknown } | undefined)?.command === "string" ? (input as { command: string }).command.trim() : "";
        if (override.current()?.source === "env") throw new HostCommandError(`${ANTIGRAVITY_COMMAND_VARIABLE} is set in Tau's environment and decides the path.`);
        if (requested) {
          try { await resolveExecutable(requested); } catch (error) { throw new HostCommandError(error instanceof Error ? error.message : String(error)); }
        }
        quota.cancel();
        await signInSettings.save({ limitsId: undefined });
        await override.set(requested || undefined);
        refreshBackend();
        await signIn.publish();
        return { command: requested || undefined };
      });
      // A single download even if two windows request the same release.
      let installing: Promise<{ version: string; path: string }> | undefined;
      const install = async () => {
        const installed = await installAntigravity({ stateDir: services.stateDir, platform, arch, onProgress: (event) => context.emit(ANTIGRAVITY_INSTALL_EVENT, event) });
        refreshBackend();
        await signIn.publish();
        return { version: installed.version, path: installed.executablePath };
      };
      context.registerCommand("install", () => installing ??= install().finally(() => { installing = undefined; }), { long: true });
      // Sign-out is the agent's own: it clears the credentials it stored in Tau's profile.
      const logout = async () => {
        const session = await openSession({
          threadId: "sign-out",
          // No session is created, so the agent needs a directory to run in, not the workspace.
          cwd: services.stateDir,
          authenticate: false,
          onUpdate: () => undefined,
          onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
          onExit: () => undefined,
        });
        try {
          if (!session.logout) throw new Error("This Antigravity runtime cannot sign out.");
          await session.logout();
          await store.clearModels();
          quota.cancel();
          await signInSettings.save({ loginRequired: true, keyringSignIn: false, limitsId: undefined });
        } finally {
          await session.close().catch(() => undefined);
        }
      };
      context.registerCommand("logout", async () => { await logout(); refreshBackend(); await signIn.publish(); return { signedOut: true }; }, { long: true });
      context.registerCommand("set-limits", async (input) => {
        const enabled = (input as { enabled?: unknown } | undefined)?.enabled;
        if (typeof enabled !== "boolean") throw new HostCommandError("Choose whether to show Antigravity limits.");
        if (enabled && (!usesBrowser(signInSettings.current.method) || !accountNow().signedIn)) {
          throw new HostCommandError("Sign in with Google before enabling plan limits.");
        }
        quota.cancel();
        await signInSettings.save({ limitsId: enabled ? signInSettings.current.limitsId ?? randomUUID() : undefined });
      });
      context.registerCommand("usage-limits", async () => {
        const choice = signInSettings.current;
        const allowed = choice.limitsId && usesBrowser(choice.method) && accountNow().signedIn;
        return { accounts: await quota.accounts(allowed ? choice.limitsId : undefined) };
      }, { access: "read", long: true, callers: [USAGE_KIT_ID] });
      // Each thread's running total, for the Usage kit; read from the store, never from Google.
      context.registerCommand("usage", async () => ({
        threads: (await store.listUsage()).map((entry) => {
          const model = entry.observedModel ?? entry.model;
          return {
            threadId: entry.tauThreadId,
            cwd: entry.cwd,
            updatedAt: entry.updatedAt,
            ...(model ? { model } : {}),
            ...(entry.usage ? { usage: { ...entry.usage } } : {}),
            ...(entry.usageTurns ? { turns: entry.usageTurns } : {}),
          };
        }),
      }), { access: "read", callers: [USAGE_KIT_ID] });
      // What each thread said, for Search Kit to find threads nobody has open; only what it lacks.
      context.registerCommand(THREAD_TEXTS_COMMAND, async (input) => store.threadTexts(input), { long: true, callers: [SEARCH_KIT_ID] });
      // Antigravity runs in a Gemini home of Tau's own, so the conversations of the user's own Antigravity are not ones it can load.
      // Onboarding says so where there are such conversations, rather than finding nothing.
      context.registerCommand("import-scan", () => {
        const root = importHome(env, ANTIGRAVITY_BACKEND_KIND);
        const own = root ? existsSync(root) : ["antigravity", "antigravity-cli"].some((name) => existsSync(join(geminiDir, name)));
        return {
          source: ANTIGRAVITY_BACKEND_KIND,
          sessions: [],
          truncated: false,
          ...(own ? { unsupported: "Tau runs Antigravity in a Gemini home of its own, so it cannot continue the conversations your Antigravity keeps in ~/.gemini." } : {}),
        };
      }, { access: "read", callers: [ONBOARDING_KIT_ID] });

      const signIn = registerSignIn(context, {
        report: async () => {
          const choice = signInSettings.current;
          const missing = await resolveExecutable().then(() => undefined, () => "Install Antigravity first.");
          return {
            methods: antigravitySignInMethods(choice, env, missing),
            account: accountNow(),
            note: "Google’s CLI manages sign-in. It may share the system keyring with your terminal. Signing out can affect both.",
          };
        },
        signIn: async (_target, method, flow) => {
          const chosen = method as AntigravityAuthMethod;
          const problem = methodProblem(chosen, signInSettings.current, env);
          if (problem) throw new Error(problem);
          quota.cancel();
          if (signInSettings.current.limitsId) await signInSettings.save({ limitsId: undefined });
          if (usesBrowser(chosen)) {
            const executable = await resolveExecutable();
            const profile = await prepare({ ...signInSettings.current, method: chosen });
            services.noteSubprocess();
            await signInWithGoogle(executable.executablePath, profile, env, flow);
          } else {
            flow.verifying(`Connecting with the ${METHOD_LABELS[chosen]}…`);
            const session = await openSession({
              threadId: "sign-in", method: chosen, cwd: services.stateDir, signal: flow.signal,
              onUpdate: () => undefined, onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
              onExit: () => undefined,
            });
            await session.close().catch(() => undefined);
          }
          flow.signal.throwIfAborted();
          await store.clearModels();
          await signInSettings.save({ method: chosen, loginRequired: false, keyringSignIn: usesBrowser(chosen) && !existsSync(paths.tokenPath), limitsId: undefined });
          return `Signed in with the ${METHOD_LABELS[chosen]}.`;
        },
        signOut: async () => {
          const choice = signInSettings.current;
          if (!usesBrowser(choice.method)) {
            await signInSettings.save({ method: "oauth-personal", loginRequired: true, keyringSignIn: false, limitsId: undefined });
            return `Antigravity no longer uses the ${METHOD_LABELS[choice.method]}; sign in again to continue.`;
          }
          await logout();
          return "Signed out of Antigravity.";
        },
        // The account decides what a session may do: the backend is registered anew and its catalog asked again.
        changed: refreshBackend,
      });
      // Agent Platform uses this project with application default credentials.
      context.registerCommand("set-sign-in", async (input) => {
        const { gcpProject, gcpLocation } = (input ?? {}) as { gcpProject?: unknown; gcpLocation?: unknown };
        try {
          await signInSettings.save({ gcpProject: typeof gcpProject === "string" ? gcpProject : "", gcpLocation: typeof gcpLocation === "string" ? gcpLocation : "" });
        } catch (error) {
          throw new HostCommandError(error instanceof Error ? error.message : String(error));
        }
        if (signInSettings.current.method === "agent-platform") refreshBackend();
        await signIn.publish();
        return signInSettings.current;
      });
      return async () => {
        quota.cancel();
        signIn.dispose();
        unregister();
        await store.flushAndRelease();
      };
    },
  };
}

export default createAntigravityHostExtension;
