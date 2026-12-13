import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lstat, mkdir, readlink, writeFile } from "node:fs/promises";
import { agentEnvironment, linkUserSkills, prepareProfile } from "./profile.js";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });


describe("Antigravity profile", () => {
  it("prepares a private home that names the auth method and nothing else", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "tau-agy-profile-"));
    directories.push(stateDir);
    const profile = await prepareProfile(stateDir);
    expect(profile.geminiHome).toBe(join(stateDir, "profile"));
    expect(JSON.parse(await readFile(profile.settingsPath, "utf8"))).toEqual({ auth: { type: "oauth-personal" } });
    expect(profile.tokenPath).toBe(join(profile.acpDirectory, "antigravity-oauth-token"));
  });

  it("strips every Google credential and knob from the environment and sets Tau's", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "tau-agy-profile-"));
    directories.push(stateDir);
    const profile = await prepareProfile(stateDir);
    const env = agentEnvironment({ PATH: "/bin", GEMINI_API_KEY: "secret", gemini_home: "/elsewhere", BROWSER: "firefox", HOME: "/Users/x" }, profile);
    expect(env).toEqual({ PATH: "/bin", HOME: "/Users/x", GEMINI_HOME: profile.geminiHome, AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
  });

  it("links the user's own skill folders into the private home, and leaves anything real in place alone", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "tau-agy-profile-"));
    const geminiDir = await mkdtemp(join(tmpdir(), "tau-agy-gemini-"));
    directories.push(stateDir, geminiDir);
    await mkdir(join(geminiDir, "config", "skills"), { recursive: true });
    const profile = await prepareProfile(stateDir);

    expect(await linkUserSkills(profile, geminiDir)).toEqual(["config/skills"]);
    expect(await readlink(join(profile.geminiHome, "config", "skills"))).toBe(join(geminiDir, "config", "skills"));
    // Running twice keeps the one link.
    expect(await linkUserSkills(profile, geminiDir)).toEqual(["config/skills"]);

    await mkdir(join(geminiDir, "antigravity-cli", "skills"), { recursive: true });
    await mkdir(join(profile.geminiHome, "antigravity-cli", "skills"), { recursive: true });
    await writeFile(join(profile.geminiHome, "antigravity-cli", "skills", "own.md"), "the agent's own");
    expect(await linkUserSkills(profile, geminiDir)).toEqual(["config/skills"]);
    expect((await lstat(join(profile.geminiHome, "antigravity-cli", "skills"))).isSymbolicLink()).toBe(false);
  });
});
