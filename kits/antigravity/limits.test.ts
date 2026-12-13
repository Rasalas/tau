import { describe, expect, it, vi } from "vitest";
import { createQuotaReader, quotaWindows } from "./limits.js";

describe("agy usage", () => {
  it("keeps model groups, recognizes resets and skips unusable buckets and duplicates", () => {
    const groups = [
      { name: "Gemini", buckets: [
        { id: "g1", window: "5h", remaining_fraction: 0.25, reset_time: "2026-12-13T04:30:00Z" },
        { id: "g2", window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
        { id: "g1", remaining_fraction: 0.1 },
      ] },
      { name: "Claude and GPT", buckets: [
        { id: "third", window: "5h", remaining_fraction: 0 },
        { id: "bad", remaining_fraction: "1" },
      ] },
    ];
    expect(quotaWindows(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups } } }))).toEqual([
      { id: "g1", label: "Gemini · 5-hour", kind: "session", usedPercent: 75, windowMinutes: 300, resetsAt: Date.parse("2026-12-13T04:30:00Z") },
      { id: "g2", label: "Gemini · Weekly", kind: "weekly", usedPercent: 0, windowMinutes: 10080 },
      { id: "third", label: "Claude and GPT · 5-hour", kind: "session", usedPercent: 100, windowMinutes: 300 },
    ]);
    expect(quotaWindows(JSON.stringify({ status: "DENIED", command: { name: "usage", data: { groups } } }))).toBeNull();
  });

  it("does no work before opt-in and discards a late result on revocation", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const read = vi.fn(async (_signal: AbortSignal) => { await pending; return []; });
    const reader = createQuotaReader(read);
    expect(await reader.accounts(undefined)).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    const request = reader.accounts("a");
    expect(reader.accounts("a")).toBe(request);
    expect(read).toHaveBeenCalledTimes(1);
    await reader.accounts(undefined);
    expect(read.mock.calls[0]![0].aborted).toBe(true);
    finish();
    expect(await request).toEqual([]);
  });

  it("does not pass through raw CLI errors", async () => {
    const reader = createQuotaReader(async () => { throw new Error("sensitive diagnostic"); });
    const answer = await reader.accounts("b");
    expect(answer[0]?.unavailable?.reason).toBe("failed");
    expect(JSON.stringify(answer)).not.toContain("sensitive");
  });
});
