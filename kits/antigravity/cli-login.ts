import { spawn } from "node:child_process";
import type { SignInFlowContext } from "tau/host-extension";
import { lineSplitter } from "../_shared/line-splitter.js";
import { acpArguments, agentEnvironment, type AntigravityProfile } from "./profile.js";

const CALLBACK = "https://antigravity.google/oauth-callback";
const FAILED = "Antigravity could not finish Google sign-in. Start sign-in again.";

function single(url: URL, name: string): string | undefined {
  const values = url.searchParams.getAll(name);
  return values.length === 1 ? values[0] : undefined;
}

function safeUrl(text: string): URL | undefined {
  if (text.length > 16_384 || /\s/u.test(text)) return undefined;
  try {
    const url = new URL(text);
    return url.username || url.password || url.hash ? undefined : url;
  } catch { return undefined; }
}

export function googleLoginState(text: string): string | undefined {
  const url = safeUrl(text);
  if (!url || url.origin !== "https://accounts.google.com" || url.pathname !== "/o/oauth2/auth"
    || single(url, "response_type") !== "code" || single(url, "redirect_uri") !== CALLBACK) return undefined;
  const state = single(url, "state");
  return state && state.length <= 512 && !/\s/u.test(state) ? state : undefined;
}

/** Never forward a pasted address. Only the matching one-time code goes to the CLI's stdin. */
export function loginCode(response: string, state: string): string | undefined {
  const text = response.trim();
  const valid = /^[\w./~-]{1,2048}$/u;
  if (valid.test(text)) return text;
  const url = safeUrl(text);
  if (!url || url.origin + url.pathname !== CALLBACK || single(url, "state") !== state || url.searchParams.has("error")) return undefined;
  const code = single(url, "code");
  return code && valid.test(code) ? code : undefined;
}

/** The CLI owns the browser flow, PKCE exchange and storage. Discard its diagnostics. */
export async function signInWithGoogle(command: string, profile: AntigravityProfile, base: NodeJS.ProcessEnv, flow: SignInFlowContext): Promise<void> {
  flow.signal.throwIfAborted();
  const env = agentEnvironment(base, profile);
  delete env.DISPLAY;
  delete env.WAYLAND_DISPLAY;
  const child = spawn(command, [...acpArguments(profile), "--login"], {
    cwd: profile.geminiHome, env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
  });
  let started = false;
  let submitted = false;
  const ask = async (url: string, state: string) => {
    flow.show({ browser: { url, instructions: "Sign in with Google, then copy the code from the Antigravity page." } });
    let message = "Paste the code or the complete address of the Antigravity page.";
    for (;;) {
      const code = loginCode(await flow.ask({ kind: "secret", message }), state);
      flow.signal.throwIfAborted();
      if (code) {
        submitted = true;
        flow.verifying("Waiting for Antigravity…");
        child.stdin.end(code + "\n");
        return;
      }
      message = "That response does not match this sign-in. Paste the code from the latest Google sign-in.";
    }
  };
  const cancel = () => { child.kill("SIGKILL"); };
  flow.signal.addEventListener("abort", cancel, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error(FAILED));
      child.once("error", fail);
      child.stdin.once("error", fail);
      child.stdout.once("error", fail);
      child.once("close", (code) => code === 0 && submitted ? resolve() : fail());
      child.stdout.on("data", lineSplitter(16_384, (line) => {
        const url = line.trim();
        if (!url.startsWith("https://")) return;
        const state = googleLoginState(url);
        if (!state || started) return fail();
        started = true;
        void ask(url, state).catch(fail);
      }, fail));
    });
  } finally {
    flow.signal.removeEventListener("abort", cancel);
    if (child.exitCode === null && child.signalCode === null) cancel();
  }
}
