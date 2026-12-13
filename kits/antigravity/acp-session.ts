import { spawnAcpProcess, type AcpExitedError, type AcpProcess, type AcpSpawnInput } from "../_acp/client.js";
import type { AcpSessionUpdate } from "../_acp/events.js";
import { AcpAgentSession, type AcpElicitationAnswer, type AcpElicitationRequest, type AcpPermissionRequest, type AcpPermissionResponse } from "../_acp/session.js";
import type { AntigravityExecutable } from "./install.js";
import { acpArguments, agentEnvironment, type AntigravityAuthMethod, type AntigravityProfile } from "./profile.js";
import { ANTIGRAVITY_CLIENT_NAME } from "./protocol.js";

export {
  configOptionValues,
  findConfigOption,
  type AcpConfigOption,
  type AcpContentBlock,
  type AcpElicitationAnswer,
  type AcpElicitationRequest,
  type AcpInitializeResult,
  type AcpPermissionOption,
  type AcpPermissionRequest,
  type AcpPermissionResponse,
  type AcpSelectOption,
  type AcpSessionSetup,
} from "../_acp/session.js";

/**
 * One ACP conversation with the Antigravity server: the shared session
 * (`kits/_acp/session.ts`) with Google's sign-in on top. The agent reads and
 * writes inside the workspace through Tau, so every edit passes through a
 * permission request first.
 */
export interface AntigravitySessionOptions {
  executable: AntigravityExecutable;
  profile: AntigravityProfile;
  cwd: string;
  baseEnv: NodeJS.ProcessEnv;
  clientVersion: string;
  customModels?: readonly string[];
  authMethod?: AntigravityAuthMethod;
  /** The chosen method's credential from the user's environment; everything else Google-related is stripped. */
  credentials?: Readonly<Record<string, string>>;
  /** Ends the process, and with it a sign-in that is still waiting for the browser. */
  signal?: AbortSignal;
  spawn?(input: AcpSpawnInput): AcpProcess;
  onUpdate(update: AcpSessionUpdate): void;
  onPermission(request: AcpPermissionRequest): Promise<AcpPermissionResponse>;
  /** A form the agent wants filled; declined without this. */
  onElicitation?(request: AcpElicitationRequest): Promise<AcpElicitationAnswer>;
  onExit?(error: AcpExitedError | undefined): void;
  /** Roots the agent may read and write through Tau; the workspace itself is always one. */
  fileRoots?: readonly string[];
  /** The user's own MCP servers, forwarded when a session is created or resumed. */
  mcpServers?: readonly unknown[];
  /** False runs `initialize` only, so a sign-out never starts an interactive sign-in. */
  authenticate?: boolean;
  timeouts?: { handshakeMs?: number; sessionMs?: number; cancelMs?: number; signInMs?: number };
}

export function acpSpawnInput(options: Pick<AntigravitySessionOptions, "executable" | "profile" | "cwd" | "baseEnv" | "credentials">): AcpSpawnInput {
  return {
    command: options.executable.executablePath,
    args: acpArguments(options.profile),
    cwd: options.cwd,
    env: agentEnvironment(options.baseEnv, options.profile, options.credentials),
  };
}

export class AntigravitySession extends AcpAgentSession {
  private constructor(options: AntigravitySessionOptions) {
    super({
      agentName: "Antigravity",
      process: (options.spawn ?? ((input) => spawnAcpProcess(input, "antigravity")))(acpSpawnInput(options)),
      cwd: options.cwd,
      clientInfo: { name: ANTIGRAVITY_CLIENT_NAME, version: options.clientVersion },
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false, elicitation: { form: {} } },
      customModels: options.customModels,
      onUpdate: options.onUpdate,
      onPermission: options.onPermission,
      ...(options.onElicitation ? { onElicitation: options.onElicitation } : {}),
      ...(options.onExit ? { onExit: options.onExit } : {}),
      ...(options.fileRoots ? { fileRoots: options.fileRoots } : {}),
      ...(options.mcpServers ? { mcpServers: options.mcpServers } : {}),
      ...(options.timeouts ? { timeouts: options.timeouts } : {}),
    });
  }

  /** Google sign-in runs only from Settings. For threads, agy reuses its own cached login. */
  static async open(options: AntigravitySessionOptions): Promise<AntigravitySession> {
    options.signal?.throwIfAborted();
    const session = new AntigravitySession(options);
    options.signal?.addEventListener("abort", () => void session.close(), { once: true });
    try {
      await session.initialize();
      if (options.authenticate === false) return session;
      const methodId = options.authMethod ?? "oauth-personal";
      if (session.initialized!.authMethods && !session.initialized!.authMethods.some((method) => method.id === methodId)) {
        throw new Error(`Antigravity offers no "${methodId}" sign-in.`);
      }
      if (methodId !== "oauth-personal") await session.authenticate(methodId);
      return session;
    } catch (error) {
      await session.close();
      throw error;
    }
  }
}
