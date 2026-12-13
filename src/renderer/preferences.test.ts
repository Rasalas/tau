// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { PreferencesStore } from "./preferences";
import { STORAGE_KEYS } from "../workbench/storage-keys";
import { createMemoryStorage, setClientStorage, type ClientStorage } from "../workbench/client-storage";

let preferences: PreferencesStore;
let storage: ClientStorage;

beforeEach(() => {
  storage = createMemoryStorage();
  setClientStorage(storage);
  preferences = new PreferencesStore();
});

it("keeps image scaling local to this client and enabled for existing users", () => {
  expect(preferences.getSnapshot().resizeImages).toBe(true);
  preferences.setResizeImages(false);
  preferences.applyConfig({ transcriptDetail: "focused" });
  expect(new PreferencesStore().getSnapshot().resizeImages).toBe(false);
});

describe("device dictation language", () => {
  it("follows the device until overridden, persists locally and is not replaced by host config", () => {
    expect(preferences.getSnapshot().dictationLanguage).toBe("");
    preferences.setDictationLanguage("de-DE");
    preferences.applyConfig({ transcriptDetail: "focused" });
    expect(new PreferencesStore().getSnapshot().dictationLanguage).toBe("de-DE");
    preferences.setDictationLanguage("");
    expect(new PreferencesStore().getSnapshot().dictationLanguage).toBe("");
  });
});

describe("settled threads", () => {
  it("can be idempotently returned to active when work resumes", () => {
    preferences.toggleSettled("thread");
    expect(preferences.isSettled("thread")).toBe(true);
    preferences.unsettle("thread");
    preferences.unsettle("thread");
    expect(preferences.isSettled("thread")).toBe(false);
  });
});

describe("transcript detail", () => {
  const write = (value: Record<string, unknown>) => {
    storage.set(STORAGE_KEYS.preferences, JSON.stringify(value));
  };

  it("starts focused", () => {
    expect(new PreferencesStore().getSnapshot().transcriptDetail).toBe("focused");
  });

  it("migrates someone who expanded thinking to the level that shows it", () => {
    write({ showThinking: true });
    expect(new PreferencesStore().getSnapshot().transcriptDetail).toBe("detailed");
  });

  it("leaves someone who never expanded thinking focused", () => {
    write({ showThinking: false });
    expect(new PreferencesStore().getSnapshot().transcriptDetail).toBe("focused");
  });

  it("prefers a stored level over the old flag, and ignores an unknown one", () => {
    write({ showThinking: true, transcriptDetail: "everything" });
    expect(new PreferencesStore().getSnapshot().transcriptDetail).toBe("everything");
    write({ transcriptDetail: "verbose" });
    expect(new PreferencesStore().getSnapshot().transcriptDetail).toBe("focused");
  });

  it("gives one thread its own level and leaves the others alone", () => {
    preferences.overrideTranscriptDetail("thread-a", "everything");
    expect(preferences.transcriptDetailFor("thread-a")).toBe("everything");
    expect(preferences.transcriptDetailFor("thread-b")).toBe("focused");
    expect(preferences.transcriptDetailFor(undefined)).toBe("focused");
  });

  it("holds one override at a time, so leaving a thread drops its own level", () => {
    preferences.overrideTranscriptDetail("thread-a", "everything");
    preferences.overrideTranscriptDetail("thread-b", "detailed");
    expect(preferences.transcriptDetailFor("thread-a")).toBe("focused");
  });

  it("never persists the override", () => {
    preferences.overrideTranscriptDetail("thread-a", "everything");
    const stored = JSON.parse(storage.get(STORAGE_KEYS.preferences) ?? "{}") as Record<string, unknown>;
    expect(stored.transcriptDetailOverride).toBeUndefined();
    expect(stored.transcriptDetail).toBe("focused");
  });

  it("a new default clears whatever one thread had chosen", () => {
    preferences.overrideTranscriptDetail("thread-a", "everything");
    preferences.setTranscriptDetail("detailed");
    expect(preferences.transcriptDetailFor("thread-a")).toBe("detailed");
  });
});

describe("new thread runtime", () => {
  it("is unset until chosen and survives a reload", () => {
    expect(preferences.getSnapshot().newThreadRuntime).toBeUndefined();
    preferences.setNewThreadRuntime("acme");
    expect(new PreferencesStore().getSnapshot().newThreadRuntime).toBe("acme");
    preferences.setNewThreadRuntime(undefined);
    expect(new PreferencesStore().getSnapshot().newThreadRuntime).toBeUndefined();
  });
});

describe("subscription login acknowledgements", () => {
  it("move to the kit that owns the warning now", () => {
    storage.set(STORAGE_KEYS.preferences, JSON.stringify({ acknowledgedSubscriptionLogins: ["anthropic", "google"] }));
    expect(new PreferencesStore().value("tau.subscription-login", "acknowledged")).toBe("anthropic,google");
  });
});

describe("host configuration sync", () => {
  it("uses the host's default transcript detail on every client, not an old device-local value", async () => {
    storage.set(STORAGE_KEYS.preferences, JSON.stringify({ transcriptDetail: "everything" }));
    const ipad = new PreferencesStore();
    const host = { getConfig: async () => ({}) } as unknown as import("../workbench/host-client").HostClient;
    ipad.bindHost(host);
    await ipad.syncFromHost();
    expect(ipad.getSnapshot().transcriptDetail).toBe("focused");
    expect(preferences.getSnapshot().transcriptDetail).toBe(ipad.getSnapshot().transcriptDetail);
  });

  it("keeps an explicit thread override while adopting the host default", () => {
    preferences.overrideTranscriptDetail("thread", "everything");
    preferences.applyConfig({});
    expect(preferences.transcriptDetailFor("thread")).toBe("everything");
    expect(preferences.transcriptDetailFor("other")).toBe("focused");
  });

  it("synchronizes preferences from host config", async () => {
    const fakeClient = {
      getConfig: async () => ({ theme: "light" as const, showCosts: false, transcriptDetail: "everything" as const }),
      updateConfig: async () => ({}),
    } as unknown as import("../workbench/host-client").HostClient;

    preferences.bindHost(fakeClient);
    await preferences.syncFromHost();

    expect(preferences.getSnapshot().theme).toBe("light");
    expect(preferences.getSnapshot().showCosts).toBe(false);
    expect(preferences.getSnapshot().transcriptDetail).toBe("everything");
  });

  it("sends updates to host config when preferences change", async () => {
    let sentPatch: unknown;
    const fakeClient = {
      getConfig: async () => ({}),
      updateConfig: async (patch: unknown) => { sentPatch = patch; return {}; },
    } as unknown as import("../workbench/host-client").HostClient;

    preferences.bindHost(fakeClient);
    preferences.setTheme("dark");

    expect(sentPatch).toEqual({ theme: "dark" });
  });

  it("syncs user themes from host and registers them", async () => {
    const store = new PreferencesStore();
    const fakeClient = {
      getConfig: async () => ({ theme: "nordic" }),
      listUserThemes: async () => [
        { id: "nordic", name: "Nordic", css: ":root { --acid: #88c0d0; }" },
      ],
    } as unknown as import("../workbench/host-client").HostClient;

    store.bindHost(fakeClient);
    await store.syncFromHost();

    const { getUserTheme, allAvailableThemes } = await import("./theme");
    expect(getUserTheme("nordic")?.name).toBe("Nordic");
    expect(allAvailableThemes()).toContain("nordic");
    expect(store.getSnapshot().theme).toBe("nordic");
  });

  it("syncs keybindings, typography, and agent params from host config", async () => {
    const store = new PreferencesStore();
    const fakeClient = {
      getConfig: async () => ({
        keybindings: { "workbench.focus-composer": "ctrl+1" },
        fontFamily: "JetBrains Mono",
        fontSize: 15,
        temperature: 0.5,
        maxTokens: 2048,
      }),
    } as unknown as import("../workbench/host-client").HostClient;

    store.bindHost(fakeClient);
    await store.syncFromHost();

    const snapshot = store.getSnapshot();
    expect(snapshot.keybindings).toEqual({ "workbench.focus-composer": "ctrl+1" });
    expect(snapshot.fontFamily).toBe("JetBrains Mono");
    expect(snapshot.fontSize).toBe(15);
    expect(snapshot.temperature).toBe(0.5);
    expect(snapshot.maxTokens).toBe(2048);
  });

  it("sends only the entry that changed, never the whole record", () => {
    const sent: unknown[] = [];
    const fakeClient = {
      getConfig: async () => ({}),
      updateConfig: async (patch: unknown) => { sent.push(patch); return {}; },
    } as unknown as import("../workbench/host-client").HostClient;
    preferences.setValue("acme", "first", "1");
    preferences.bindHost(fakeClient);
    preferences.setValue("acme", "second", "2");
    preferences.setOption("acme", "flag", true);
    expect(sent).toEqual([{ values: { "acme.second": "2" } }, { options: { "acme.flag": true } }]);
  });

  it("sends one runtime's model preferences, keeps recent models to itself, and follows the host", () => {
    const sent: unknown[] = [];
    const fakeClient = {
      getConfig: async () => ({}),
      updateConfig: async (patch: unknown) => { sent.push(patch); return {}; },
    } as unknown as import("../workbench/host-client").HostClient;
    preferences.bindHost(fakeClient);
    sent.length = 0;
    preferences.toggleHiddenModel("codex", "openai/o4-mini");
    preferences.noteModelUsed("codex:openai/gpt-5.6-luna");
    preferences.noteModelUsed("openai/gpt-5.6-sol");
    preferences.noteModelUsed("codex:openai/gpt-5.6-luna");
    expect(sent).toEqual([{ modelPreferences: { codex: { hidden: ["openai/o4-mini"] } } }]);
    expect(preferences.getSnapshot().recentModels).toEqual(["codex:openai/gpt-5.6-luna", "openai/gpt-5.6-sol"]);
    preferences.applyConfig({ modelPreferences: { pi: { order: ["openai/gpt-5.6-luna"] } } });
    expect(preferences.getSnapshot().modelPreferences).toEqual({ codex: { hidden: ["openai/o4-mini"] }, pi: { order: ["openai/gpt-5.6-luna"] } });
  });

  it("keeps the workspace it was told about when the host is bound without one", async () => {
    const asked: Array<string | undefined> = [];
    const fakeClient = { getConfig: async (workspaceId?: string) => { asked.push(workspaceId); return {}; }, updateConfig: async () => ({}) } as unknown as import("../workbench/host-client").HostClient;
    const store = new PreferencesStore();
    store.setWorkspace("/work/app");
    store.bindHost(fakeClient);
    await store.syncFromHost();
    expect(asked.at(-1)).toBe("/work/app");
  });

  it("forgets what the host said before and no longer says", async () => {
    const store = new PreferencesStore();
    let config: import("../shared/contracts").TauConfig = { showCosts: false, fontSize: 15, values: { "acme.mode": "project" } };
    const fakeClient = { getConfig: async () => config, updateConfig: async () => ({}) } as unknown as import("../workbench/host-client").HostClient;
    store.setValue("acme", "local", "kept");
    store.bindHost(fakeClient);
    await store.syncFromHost();
    expect(store.getSnapshot()).toMatchObject({ showCosts: false, fontSize: 15, extensionValues: { "acme.local": "kept", "acme.mode": "project" } });

    config = {};
    await store.syncFromHost();
    expect(store.getSnapshot().showCosts).toBe(true);
    expect(store.getSnapshot().fontSize).toBeUndefined();
    expect(store.getSnapshot().extensionValues).toEqual({ "acme.local": "kept" });
  });

  it("updates and persists fontSize and fontFamily", () => {
    preferences.setFontSize(14);
    preferences.setFontFamily("Fira Code");

    const snapshot = preferences.getSnapshot();
    expect(snapshot.fontSize).toBe(14);
    expect(snapshot.fontFamily).toBe("Fira Code");

    const reloaded = new PreferencesStore().getSnapshot();
    expect(reloaded.fontSize).toBe(14);
    expect(reloaded.fontFamily).toBe("Fira Code");
  });
});


describe("a page showing another machine", () => {
  /** The shown machine's global config, with `update-config` and `clear-config` as the host applies them. */
  function shownMachine(initial: Record<string, unknown>) {
    let config: Record<string, unknown> = { ...initial };
    const cleared: string[][] = [];
    const client = {
      getConfig: async () => ({ ...config }),
      updateConfig: async (patch: Record<string, unknown>) => { config = { ...config, ...patch }; return { ...config }; },
      clearConfig: async (keys: string[]) => { cleared.push(keys); config = Object.fromEntries(Object.entries(config).filter(([key]) => !keys.includes(key))); return { host: config }; },
    } as unknown as import("../workbench/host-client").HostClient;
    return { client, config: () => config, cleared };
  }

  function ownMachine(initial: Record<string, unknown>) {
    const sent: unknown[] = [];
    return { sent, source: { get: async () => ({ ...initial }), set: async (patch: Record<string, unknown>) => { sent.push(patch); return patch; } } };
  }

  it("looks as the own machine does: the shown machine takes its values, and drops what the own machine leaves at the default", async () => {
    const rex = shownMachine({ theme: "light", transcriptDetail: "focused", hostBackground: true });
    const mac = ownMachine({ transcriptDetail: "everything" });
    const store = new PreferencesStore();
    store.bindHost(rex.client, undefined, mac.source);
    await store.syncFromHost();
    expect(store.getSnapshot().transcriptDetail).toBe("everything");
    expect(store.getSnapshot().theme).toBe("system");
    // The machine's own settings stay that machine's.
    expect(rex.config()).toEqual({ transcriptDetail: "everything", hostBackground: true });
    expect(mac.sent).toEqual([]);
  });

  it("sends a change of the look made here back to the own machine, and nothing else", async () => {
    const rex = shownMachine({});
    const mac = ownMachine({ transcriptDetail: "everything" });
    const store = new PreferencesStore();
    store.bindHost(rex.client, undefined, mac.source);
    await store.syncFromHost();
    store.setTranscriptDetail("detailed");
    store.setHostBackground(true);
    expect(mac.sent).toEqual([{ transcriptDetail: "detailed" }]);
  });

  it("sends back what this page's settings wrote to the shown machine", async () => {
    const rex = shownMachine({});
    const mac = ownMachine({ showCosts: true });
    const store = new PreferencesStore();
    store.bindHost(rex.client, undefined, mac.source);
    await store.syncFromHost();
    // Settings write a level directly, then ask the store to read the host again.
    await rex.client.updateConfig({ showCosts: false });
    await store.syncFromHost();
    expect(mac.sent).toEqual([{ showCosts: false }]);
  });

  it("leaves the shown machine alone on the own machine's page", async () => {
    const own = shownMachine({ theme: "light" });
    const store = new PreferencesStore();
    store.bindHost(own.client);
    await store.syncFromHost();
    expect(own.cleared).toEqual([]);
    expect(own.config()).toEqual({ theme: "light" });
  });
});

describe("favourite and hidden models follow the host", () => {
  type Client = import("../workbench/host-client").HostClient;
  const bound = (store: PreferencesStore) => store.bindHost({ getConfig: async () => ({}), updateConfig: async () => ({}) } as unknown as Client);

  it("keeps a favourite clicked after the echo of an earlier click", () => {
    bound(preferences);
    preferences.applyConfig({});
    preferences.toggleFavouriteModel("a");
    preferences.toggleFavouriteModel("b");
    // The host's answer to the first write arrives after the second click.
    preferences.applyConfig({ favouriteModels: ["a"] });
    expect(preferences.getSnapshot().favouriteModels).toEqual(["a", "b"]);
    preferences.applyConfig({ favouriteModels: ["a", "b"] });
    expect(preferences.getSnapshot().favouriteModels).toEqual(["a", "b"]);
  });

  it("takes a favourite another client added and drops one it removed, keeping its own click", () => {
    bound(preferences);
    preferences.applyConfig({ favouriteModels: ["a", "b"] });
    preferences.toggleFavouriteModel("c");
    preferences.applyConfig({ favouriteModels: ["b", "d"] });
    expect(preferences.getSnapshot().favouriteModels).toEqual(["b", "c", "d"]);
  });

  it("does not lose the other client's favourite when both click quickly", () => {
    const host = { config: {} as import("../shared/contracts").TauConfig };
    const clients: PreferencesStore[] = [];
    const connect = () => {
      const store = new PreferencesStore();
      store.bindHost({ getConfig: async () => host.config, updateConfig: async (patch: import("../shared/contracts").TauConfig) => { host.config = { ...host.config, ...patch }; return host.config; } } as unknown as Client);
      clients.push(store);
      return store;
    };
    const desktop = connect();
    const phone = connect();
    desktop.applyConfig(host.config);
    phone.applyConfig(host.config);
    desktop.toggleFavouriteModel("a");
    // The phone hears the desktop's write before its own click.
    phone.applyConfig(host.config);
    phone.toggleFavouriteModel("b");
    desktop.applyConfig(host.config);
    expect(host.config.favouriteModels).toEqual(["a", "b"]);
    expect(desktop.getSnapshot().favouriteModels).toEqual(["a", "b"]);
  });

  it("keeps a model hidden in a quick second click against the echo of the first", () => {
    bound(preferences);
    preferences.applyConfig({});
    preferences.toggleHiddenModel("pi", "a");
    preferences.toggleHiddenModel("pi", "b");
    preferences.applyConfig({ modelPreferences: { pi: { hidden: ["a"] } } });
    expect(preferences.getSnapshot().modelPreferences.pi?.hidden).toEqual(["a", "b"]);
    preferences.applyConfig({ modelPreferences: { pi: { hidden: ["a", "b"] } } });
    expect(preferences.getSnapshot().modelPreferences.pi?.hidden).toEqual(["a", "b"]);
  });

  it("takes the host's order for a runtime while keeping its own unanswered hide", () => {
    bound(preferences);
    preferences.applyConfig({ modelPreferences: { pi: { order: ["x"] } } });
    preferences.toggleHiddenModel("pi", "a");
    preferences.applyConfig({ modelPreferences: { pi: { order: ["y", "x"] } } });
    expect(preferences.getSnapshot().modelPreferences.pi).toEqual({ order: ["y", "x"], hidden: ["a"] });
  });
});


describe("model labels follow config", () => {
  it("persists labels, keeps them while hiding and replaces or clears a project's labels", () => {
    preferences.applyConfig({ modelPreferences: { pi: { names: { "a/b": "Global" } } } });
    expect(new PreferencesStore().getSnapshot().modelPreferences.pi?.names).toEqual({ "a/b": "Global" });
    preferences.toggleHiddenModel("pi", "a/b");
    expect(preferences.getSnapshot().modelPreferences.pi).toEqual({ hidden: ["a/b"], names: { "a/b": "Global" } });
    preferences.applyConfig({ modelPreferences: { pi: { names: { "a/b": "Project" } } } });
    expect(preferences.getSnapshot().modelPreferences.pi?.names).toEqual({ "a/b": "Project" });
    preferences.applyConfig({ modelPreferences: { pi: {} } });
    expect(preferences.getSnapshot().modelPreferences.pi?.names).toBeUndefined();
    preferences.applyConfig({});
    expect(new PreferencesStore().getSnapshot().modelPreferences.pi).toBeUndefined();
  });
});
