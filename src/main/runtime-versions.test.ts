import { describe, expect, it, vi } from "vitest";
import type { HostRuntimeBackendProvider } from "./host-extensions.js";
import { RuntimeVersions } from "./runtime-versions.js";

function provider(kind: string, version?: HostRuntimeBackendProvider["version"]): HostRuntimeBackendProvider {
  return { kind, adapter: {} as never, listThreads: async () => [], lookup: async () => undefined, open: async () => { throw new Error("unused"); }, composerCommands: () => [], ...(version ? { version } : {}) };
}

describe("RuntimeVersions", () => {
  it("does not roll back a manual refresh when a startup probe finishes late", async () => {
    let finish!: (version: { tool: string; latest: string }) => void;
    const pending = new Promise<{ tool: string; latest: string }>((resolve) => { finish = resolve; });
    const version = vi.fn().mockReturnValueOnce(pending).mockResolvedValue({ tool: "codex", latest: "2.0.0" });
    const onChange = vi.fn();
    const registered = [provider("codex", version)];
    const versions = new RuntimeVersions({ providers: () => registered, onChange, log: vi.fn(), now: () => 10, env: {} });
    versions.refresh();
    await versions.recheck("codex");
    finish({ tool: "codex", latest: "1.0.0" });
    await pending;
    expect(versions.get("codex")?.latest).toBe("2.0.0");
    expect(onChange).toHaveBeenCalledOnce();
  });

  it("asks each backend once a day and reports a change once", async () => {
    let now = 0;
    const version = vi.fn(async () => ({ tool: "codex", installed: "0.154.0", latest: "0.155.1" }));
    const onChange = vi.fn();
    const registered = [provider("codex", version), provider("plain")];
    const versions = new RuntimeVersions({ providers: () => registered, onChange, log: () => undefined, now: () => now, env: {} });
    versions.refresh();
    versions.refresh();
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(versions.get("codex")).toEqual({ tool: "codex", installed: "0.154.0", latest: "0.155.1" });
    expect(versions.get("plain")).toBeUndefined();
    expect(version).toHaveBeenCalledTimes(1);
    now += 24 * 60 * 60 * 1000;
    versions.refresh();
    await vi.waitFor(() => expect(version).toHaveBeenCalledTimes(2));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("logs a failing backend and keeps nothing for it", async () => {
    const log = vi.fn();
    const versions = new RuntimeVersions({ providers: () => [provider("broken", async () => { throw new Error("no binary"); })], onChange: () => undefined, log });
    versions.refresh();
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith("runtime-version.failed", "broken: no binary"));
    expect(versions.get("broken")).toBeUndefined();
  });

  it("asks a kind registered anew at once, as after its instance was edited", async () => {
    const first = vi.fn(async () => ({ tool: "codex", installed: "0.154.0" }));
    const second = vi.fn(async () => ({ tool: "codex", installed: "0.160.0" }));
    let registered = [provider("codex@work", first)];
    const versions = new RuntimeVersions({ providers: () => registered, onChange: () => undefined, log: () => undefined, now: () => 0 });
    versions.refresh();
    await vi.waitFor(() => expect(versions.get("codex@work")?.installed).toBe("0.154.0"));
    registered = [provider("codex@work", second)];
    versions.refresh();
    await vi.waitFor(() => expect(versions.get("codex@work")?.installed).toBe("0.160.0"));
    expect(first).toHaveBeenCalledTimes(1);
  });

  it("asks no backend nobody uses, but an explicit recheck still does", async () => {
    const version = vi.fn(async () => ({ tool: "codex", installed: "0.154.0" }));
    let used = false;
    const versions = new RuntimeVersions({ providers: () => [provider("codex", version)], inUse: () => used, onChange: () => undefined, log: () => undefined, now: () => 0 });
    versions.refresh();
    expect(version).not.toHaveBeenCalled();
    await versions.recheck("codex");
    expect(version).toHaveBeenCalledTimes(1);
    used = true;
    versions.refresh();
    await vi.waitFor(() => expect(version).toHaveBeenCalledTimes(2));
  });

  it("keeps no newer release while TAU_NO_RUNTIME_UPDATES=1, so no client offers an update", async () => {
    const version = vi.fn(async () => ({ tool: "claude", installed: "2.1.281", latest: "2.1.282", updateCommand: "claude update" }));
    const versions = new RuntimeVersions({ providers: () => [provider("claude-code", version)], onChange: () => undefined, log: () => undefined, env: { TAU_NO_RUNTIME_UPDATES: "1" } });
    versions.refresh();
    await vi.waitFor(() => expect(versions.get("claude-code")).toEqual({ tool: "claude", installed: "2.1.281", updateCommand: "claude update" }));
  });
});
