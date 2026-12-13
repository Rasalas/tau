import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { LimitHistory } from "./limit-history.js";
import { readLimitsAnswer } from "./host.js";
import type { UsageLimitAccount } from "./protocol.js";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
it("persists real observations, deduplicates cached reads, retains failures and forgets signed-out accounts", async () => {
  const root = await mkdtemp(join(tmpdir(), "tau-quota-")); dirs.push(root);
  const file = join(root, "history.json");
  const history = new LimitHistory(file, readLimitsAnswer);
  const account: UsageLimitAccount = { id: "a", runtime: "codex", label: "Codex", checkedAt: 100_000, windows: [{ id: "w", label: "Week", kind: "weekly", usedPercent: 30 }] };
  const answers = [{ source: "codex", accounts: [account] }];
  await history.load(100_000);
  expect(await history.record(answers, 100_000)).toHaveLength(1);
  const written = await stat(file);
  expect(await history.record(answers, 200_000)).toHaveLength(1);
  expect((await stat(file)).ino).toBe(written.ino);
  const restored = new LimitHistory(file, readLimitsAnswer);
  await restored.load(200_000);
  expect(restored.latest("codex")).toEqual([account]);
  expect(await restored.record([{ source: "codex" }], 200_000)).toHaveLength(1);
  expect(await restored.record([{ source: "codex", accounts: [{ ...account, unavailable: { reason: "signed-out" }, windows: [] }] }], 200_000)).toEqual([]);
  await restored.record(answers, 200_000);
  expect(await restored.record([], 100_000 + 86_400_001)).toEqual([]);
});

it("keeps sources separate and retries a failed write even if the next answer is cached", async () => {
  const root = await mkdtemp(join(tmpdir(), "tau-quota-")); dirs.push(root);
  const file = join(root, "history.json");
  const history = new LimitHistory(file, readLimitsAnswer);
  const account: UsageLimitAccount = { id: "shared", runtime: "codex", label: "Plan", checkedAt: 100, windows: [{ id: "w", label: "Week", kind: "weekly", usedPercent: 30 }] };
  const answers = [{ source: "a", accounts: [account] }, { source: "b", accounts: [{ ...account, checkedAt: 90 }] }];
  await mkdir(file + ".tmp");
  await expect(history.record(answers, 100)).rejects.toThrow();
  await rm(file + ".tmp", { recursive: true });
  expect((await history.record(answers, 101)).map((sample) => sample.source)).toEqual(["b", "a"]);
  const restored = new LimitHistory(file, readLimitsAnswer);
  await restored.load(102);
  expect(await restored.record([{ source: "a", accounts: [] }], 102)).toEqual([{ source: "b", account: { ...account, checkedAt: 90 } }]);
});
