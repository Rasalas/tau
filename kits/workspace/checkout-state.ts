import { lstat, opendir, readdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

type Run = (cwd: string, args: string[]) => Promise<string>;

const operations = [
  ["rebase-merge", "rebase"], ["rebase-apply", "rebase or am"], ["MERGE_HEAD", "merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"], ["REVERT_HEAD", "revert"], ["REBASE_HEAD", "rebase"],
  ["sequencer", "cherry-pick or revert"], ["MERGE_AUTOSTASH", "merge with autostash"],
  ["BISECT_LOG", "bisect"], ["index.lock", "write to the index"],
] as const;

/** The per-checkout directory can differ from the shared repository, even for nested callers. */
export async function checkoutOperation(cwd: string, git: Run): Promise<string | undefined> {
  const result = (await git(cwd, ["rev-parse", "--absolute-git-dir", "--show-ref-format"])).replace(/\r?\n$/u, "");
  const split = result.lastIndexOf("\n");
  const dir = split < 0 ? result : result.slice(0, split).replace(/\r$/u, "");
  if (!isAbsolute(dir)) throw new Error("Cannot locate this checkout's Git directory.");
  const names = new Set(await readdir(dir));
  const held = operations.find(([name]) => names.has(name));
  if (held) return held[1];
  // Old Git echoes an unknown --show-ref-format and only supports loose operation files.
  if (result.slice(split + 1) !== "reftable") return;
  for (const [name, operation] of operations) {
    if (!name.endsWith("_HEAD") && name !== "MERGE_AUTOSTASH") continue;
    const found = await git(cwd, ["-c", "core.warnAmbiguousRefs=false", "rev-parse", "--quiet", "--verify", "--symbolic-full-name", name])
      .catch((error: unknown) => {
        if ((error as { code?: unknown }).code === 1) return "";
        throw error;
      });
    if (found.trim() === name) return operation;
  }
}

export async function requireIdleCheckout(cwd: string, git: Run): Promise<void> {
  const operation = await checkoutOperation(cwd, git);
  if (operation) throw new Error("A Git " + operation + " is in progress. Finish or abort it in this checkout first.");
}

/** Never abort a different merge that started between our preflight and Git taking its lock. */
export async function abortOwnMerge(cwd: string, tip: string, git: Run): Promise<boolean> {
  const merging = await git(cwd, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]).catch(() => "");
  if (!tip || merging.trim() !== tip) return false;
  await git(cwd, ["merge", "--abort"]);
  return true;
}

/**
 * Status skips files in uninitialized submodules, even without .gitmodules.
 * Inspect only index gitlinks. Never descend through a symlink or enumerate a
 * large child checkout. A single directory entry is enough to keep it.
 */
export async function hasSubmoduleFiles(cwd: string, git: Run): Promise<boolean> {
  const index = await git(cwd, ["ls-files", "--stage", "-z"]);
  for (const item of index.matchAll(/(?:^|\0)160000 [^\t\0]*\t([^\0]*)/gu)) {
    const path = item[1]!;
    if (path.includes("\uFFFD") || isAbsolute(path) || path.includes("\\")) return true;
    const parts = path.split("/");
    let folder = cwd;
    let missing = false;
    for (const part of parts) {
      if (!part || part === "." || part === "..") return true;
      folder = join(folder, part);
      const info = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (!info) { missing = true; break; }
      if (!info.isDirectory()) return true;
    }
    if (missing) continue;
    const directory = await opendir(folder);
    try { if (await directory.read()) return true; }
    finally { await directory.close(); }
  }
  return false;
}
