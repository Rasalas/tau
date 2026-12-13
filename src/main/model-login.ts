import { HostCommandError } from "./host-extension-errors.js";

/** The credential kind a runtime reports for a provider, as far as the workbench cares. */
export interface ProviderLoginSource {
  isUsingOAuth?(provider: string): boolean;
  isUsingSubscription?(provider: string): boolean;
}

/** "subscription" when the runtime reaches the provider through a consumer-subscription login it performed. */
export function modelLogin(runtime: ProviderLoginSource | undefined, provider: string): "subscription" | undefined {
  try {
    return runtime?.isUsingSubscription?.(provider) === true ? "subscription" : undefined;
  } catch {
    return undefined;
  }
}

/** Applies only to Pi. Google's own agy runtime handles its subscription over ACP. */
export function antigravityOAuth(provider: string, subscription: boolean): boolean {
  return provider === "google-antigravity" || (provider === "google" && subscription);
}

export const ANTIGRAVITY_LOGIN_HELP = "Use Settings → Runtimes → Antigravity for your Google subscription, or use a Gemini API key in Pi.";

export function blockedPiLogin(runtime: ProviderLoginSource, provider: string): boolean {
  if (provider !== "google-antigravity" && provider !== "google") return false;
  const subscription = runtime.isUsingSubscription?.(provider) === true;
  return antigravityOAuth(provider, subscription) && (subscription || runtime.isUsingOAuth?.(provider) === true);
}

export function requirePiLoginAllowed(runtime: ProviderLoginSource, provider: string | undefined): void {
  if (provider && blockedPiLogin(runtime, provider)) throw new HostCommandError(ANTIGRAVITY_LOGIN_HELP);
}
