import { mkdir, readFile, writeFile } from "node:fs/promises";
import { renameReplacing } from "../_shared/atomic-rename.js";
import { dirname } from "node:path";
import type { UsageLimitAccount, UsageLimitSample } from "./protocol.js";

const DAY = 86_400_000;
const MAX_SAMPLES = 12_000;

/** Bounded local observations. A cached provider answer is not a new measurement. */
export class LimitHistory {
  private samples: UsageLimitSample[] = [];
  private loaded = false;
  private dirty = false;

  constructor(private readonly file: string, private readonly decode: (value: unknown) => UsageLimitAccount[] | undefined) {}

  async load(now: number): Promise<void> {
    if (this.loaded) return;
    try {
      const raw: unknown = JSON.parse(await readFile(this.file, "utf8"));
      if (Array.isArray(raw)) this.samples = raw.slice(-MAX_SAMPLES).flatMap((sample) => {
        if (!sample || typeof sample.source !== "string") return [];
        const account = this.decode({ accounts: [sample.account] })?.[0];
        return account && account.checkedAt > now - DAY && account.checkedAt <= now && !account.unavailable
          ? [{ source: sample.source, account }] : [];
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    this.loaded = true;
  }

  latest(source: string): UsageLimitAccount[] {
    const accounts = new Map<string, UsageLimitAccount>();
    for (const sample of this.samples) if (sample.source === source) accounts.set(sample.account.id, sample.account);
    return [...accounts.values()];
  }

  async record(answers: { source: string; accounts?: UsageLimitAccount[] }[], now: number): Promise<UsageLimitSample[]> {
    // A missing answer preserves the source. A successful answer retires absent accounts.
    const latest = new Map<string, Map<string, number>>();
    for (const { source, accounts } of answers) {
      if (!accounts) continue;
      const present = new Map<string, number>();
      for (const account of accounts) {
        const reason = account.unavailable?.reason;
        if (reason !== "signed-out" && reason !== "unsupported") present.set(account.id, -Infinity);
      }
      latest.set(source, present);
    }

    // Prune and index in one pass, independent of the number of sources and accounts.
    const kept = this.samples.filter(({ source, account }) => {
      if (account.checkedAt <= now - DAY || account.checkedAt > now) return false;
      const present = latest.get(source);
      if (!present) return true;
      const at = present.get(account.id);
      if (at === undefined) return false;
      if (account.checkedAt > at) present.set(account.id, account.checkedAt);
      return true;
    });
    this.dirty ||= kept.length !== this.samples.length;
    const before = kept.length;
    for (const { source, accounts } of answers) {
      const present = latest.get(source);
      if (!accounts || !present) continue;
      for (const account of accounts) {
        if (account.unavailable || !account.windows.length || account.checkedAt <= now - DAY || account.checkedAt > now) continue;
        const previous = present.get(account.id);
        if (previous === undefined || previous >= account.checkedAt) continue;
        kept.push({ source, account });
        present.set(account.id, account.checkedAt);
      }
    }
    if (kept.length > before) {
      kept.sort((a, b) => a.account.checkedAt - b.account.checkedAt);
      if (kept.length > MAX_SAMPLES) kept.splice(0, kept.length - MAX_SAMPLES);
      this.dirty = true;
    }
    if (!this.dirty) return kept;
    this.samples = kept;
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(`${this.file}.tmp`, JSON.stringify(this.samples));
    await renameReplacing(`${this.file}.tmp`, this.file);
    this.dirty = false;
    return [...this.samples];
  }
}
