import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { abortOwnMerge, checkoutOperation } from "./checkout-state.js";
import { mergeBranch } from "./branch-commit.js";
import { runGitCommand } from "./git-command.js";
import { commit, stageFile, unstageFile, revertFile } from "./workspace-git.js";

const roots: string[] = [];
afterEach(async () => { for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true }); });

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "tau-interrupted-")));
  roots.push(root);
  const cwd = join(root, "main");
  await mkdir(cwd);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "--quiet", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  const save = async (value: string) => {
    await writeFile(join(cwd, "file"), value);
    git("add", "file");
    git("commit", "-qm", value);
  };
  await save("base");
  return { root, cwd, git, save };
}

it("leaves a real interrupted merge and its index intact across merge and commit attempts", async () => {
  const { cwd, git, save } = await fixture();
  git("checkout", "-qb", "side");
  await save("side");
  git("checkout", "-q", "main");
  await save("local");
  expect(() => git("merge", "side")).toThrow();
  const head = git("rev-parse", "MERGE_HEAD");
  const unmerged = git("ls-files", "-u");
  await expect(mergeBranch(cwd, "side")).rejects.toThrow(/merge is in progress/u);
  await expect(commit(cwd, "partial", false)).rejects.toThrow(/merge is in progress/u);
  expect(await abortOwnMerge(cwd, git("rev-parse", "HEAD"), runGitCommand)).toBe(false);
  expect(git("rev-parse", "MERGE_HEAD")).toBe(head);
  expect(git("ls-files", "-u")).toBe(unmerged);
  expect(await readFile(join(cwd, "file"), "utf8")).toContain("<<<<<<<");
});

it("checks per-worktree state and refuses to stage unrelated files during an interrupted sequence", async () => {
  const { cwd, git, root } = await fixture();
  const linked = join(root, "linked");
  git("worktree", "add", "-qb", "second", linked);
  const admin = git("-C", linked, "rev-parse", "--absolute-git-dir");
  await writeFile(join(linked, "draft"), "draft");
  for (const marker of ["sequencer", "rebase-merge", "rebase-apply"]) {
    await mkdir(join(admin, marker));
    await expect(commit(linked, "oops", false)).rejects.toThrow(/in progress/u);
    expect(git("-C", linked, "diff", "--cached", "--name-only")).toBe("");
    expect(await checkoutOperation(cwd, runGitCommand)).toBeUndefined();
    await rm(join(admin, marker), { recursive: true });
  }
});

it("protects a bisect and a pending index write until Git finishes", async () => {
  const { cwd, git } = await fixture();
  git("bisect", "start");
  expect(await checkoutOperation(cwd, runGitCommand)).toBe("bisect");
  git("bisect", "reset");
  expect(await checkoutOperation(cwd, runGitCommand)).toBeUndefined();
  await writeFile(join(cwd, ".git", "index.lock"), "");
  expect(await checkoutOperation(cwd, runGitCommand)).toBe("write to the index");
});

it("recognizes root refs stored by reftable and ignores same-named branches", async ({ skip }) => {
  const { cwd, git } = await fixture();
  try { git("refs", "migrate", "--ref-format=reftable"); } catch { skip(); }
  git("branch", "CHERRY_PICK_HEAD");
  expect(await checkoutOperation(cwd, runGitCommand)).toBeUndefined();
  git("update-ref", "CHERRY_PICK_HEAD", "HEAD");
  expect(await checkoutOperation(cwd, runGitCommand)).toBe("cherry-pick");
});

it.skipIf(process.platform === "win32")("keeps literal wildcard names separate when staging, unstaging and discarding", async () => {
  const { cwd, git } = await fixture();
  for (const name of ["*.ts", "keep.ts"]) await writeFile(join(cwd, name), "work");
  await stageFile(cwd, "*.ts");
  expect(git("diff", "--cached", "--name-only")).toBe("*.ts");
  git("add", "keep.ts");
  await unstageFile(cwd, "*.ts");
  await revertFile(cwd, "*.ts");
  expect(git("diff", "--cached", "--name-only")).toBe("keep.ts");
  expect(await readFile(join(cwd, "keep.ts"), "utf8")).toBe("work");
});
