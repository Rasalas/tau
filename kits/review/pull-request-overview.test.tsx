// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StageTabHandle, UiFileDiff, WorkbenchActions } from "tau";
import { readLinkInput } from "./link-dialog.js";
import type { PullRequestList, ThreadPullRequestLink } from "./protocol.js";
import type { PullRequestClient } from "./pull-request-client.js";
import { hideWhitespace } from "./pull-request-diff.js";
import { parseGitHubList } from "./pull-request-list-json.js";
import { listAcrossMachines, projectsByMachine, PullRequestListView } from "./pull-request-list-view.js";
import { ProjectOrderSource } from "./project-order.js";
import { ThreadLinkRows } from "./thread-links-store.js";
import { TestThreadStore } from "../../src/renderer/test-support/test-providers.js";
import { LinkWatcher, worthShowing } from "./proactive-panels.js";

afterEach(cleanup);

const rows = parseGitHubList(readFileSync(join(import.meta.dirname, "fixtures", "gh-pr-list.json"), "utf8"), "BagToad");

function listClient(answer: (input: Parameters<PullRequestClient["list"]>[0]) => PullRequestList): PullRequestClient {
  return { list: vi.fn(async (input) => answer(input)) } as unknown as PullRequestClient;
}

const handle = (): StageTabHandle => ({ id: "ext:review.pull-requests", setTitle: vi.fn(), setDirty: vi.fn(), onClose: () => () => undefined });
const actions = () => ({ openExternal: vi.fn(), notify: vi.fn() }) as unknown as WorkbenchActions;

describe("the Pull Requests page", () => {
  it("opens pasted requests outside the first page, preserving ordinary searches and matching the right workspace", async () => {
    const client = listClient(() => ({ service: "github", host: "github.com", repo: "cli/cli", entries: rows.slice(0, 1), truncated: true, limit: 100 }));
    const open = vi.fn();
    const app = actions();
    render(<PullRequestListView params={{ workspace: "/cli" }} handle={handle()} actions={app} client={client} open={open} />);
    await screen.findByRole("button", { name: /^#/u });
    const field = screen.getByRole("searchbox") as HTMLInputElement;
    const paste = (value: string) => fireEvent.paste(field, { clipboardData: { getData: () => value } });
    expect(paste(" https://github.com/cli/cli/pull/456/checks?private=1#test ")).toBe(false);
    expect(open).toHaveBeenCalledWith({ ref: expect.objectContaining({ url: "https://github.com/cli/cli/pull/456", number: 456 }) }, "/cli", "checks");
    expect(paste("label:bug")).toBe(true);
    expect(paste("https://example.org/o/n/pull/7")).toBe(false);
    expect(app.notify).toHaveBeenCalled();
    for (const text of ["https://github.com/o/n/pull/0", "https://a@github.com/o/n/pull/15", "https://dev.azure.com/org/proj/_git/%XX/pullrequest/2", "https://github.com/o/n/pull/7 foo"]) expect(paste(text)).toBe(true);
    fireEvent.change(field, { target: { value: "bug" } });
    expect(paste("https://github.com/cli/cli/pull/1")).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    fireEvent.change(field, { target: { value: "https://gitlab.com/group/team/app/-/merge_requests/9" } });
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    expect(open).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(open).toHaveBeenLastCalledWith({ ref: expect.objectContaining({ repo: "group/team/app", number: 9 }) }, undefined);
    expect(field.value).toBe("");
    expect(client.list).toHaveBeenCalledTimes(1);
  });

  it("keeps a thread's tab to its project and leads to Reviews' Remote tab for the rest", async () => {
    const client = listClient(() => ({ service: "github", host: "github.com", repo: "cli/cli", entries: rows.slice(0, 1), truncated: false, limit: 100 }));
    const openPage = vi.fn();
    render(<PullRequestListView params={{ workspace: "/project" }} handle={handle()} actions={{ ...actions(), openPage } as unknown as WorkbenchActions} client={client} open={vi.fn()} />);
    await screen.findByRole("button", { name: /^#/u });
    expect(screen.queryByRole("button", { name: /^Projects:/u })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Filter pull requests" }));
    expect(screen.queryByRole("menuitem", { name: /Project/u })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "All projects" }));
    expect(openPage).toHaveBeenCalledWith("review.reviews", { tab: "remote" });
  });


  it("draws the page's list as a table, and a thread's tab as rows", async () => {
    const client = listClient(() => ({ service: "github", host: "github.com", repo: "cli/cli", entries: rows.slice(0, 2), truncated: false, limit: 100 }));
    render(<TestThreadStore threads={[]} projects={[]}><PullRequestListView surface="page" params={{ scope: "all" }} actions={actions()} client={{ ...client, listMany: vi.fn(async () => ({ lists: [{ service: "github" as const, host: "github.com", repo: "cli/cli", entries: rows.slice(0, 2), truncated: false, limit: 100, workspaces: ["/cli"] }], failures: [] })) } as unknown as PullRequestClient} open={vi.fn()} /></TestThreadStore>);
    const first = await screen.findByRole("button", { name: `#${rows[0]!.ref.number} ${rows[0]!.title}` });
    expect(screen.getByRole("heading", { name: "All pull requests" })).toBeTruthy();
    expect(screen.queryByText(/^The pull and merge requests of your projects/u)).toBeNull();
    expect(document.querySelector(".pr-tcolumns")).toBeNull();
    expect(first.textContent).toContain(`#${rows[0]!.ref.number} · ${rows[0]!.author!.login}`);
    expect(first.textContent).toContain(`${rows[0]!.headRef} → ${rows[0]!.baseRef}`);
    expect(within(first).getByRole("img", { name: /^(Open|Draft)$/u })).toBeTruthy();
    expect(within(first).getByText(rows[0]!.author!.login)).toBeTruthy();
    cleanup();
    render(<PullRequestListView params={{ workspace: "/project" }} handle={handle()} actions={actions()} client={client} open={vi.fn()} />);
    await screen.findAllByRole("button", { name: /^#/u });
    expect(document.querySelector(".pr-tcolumns")).toBeNull();
  });

  it("says in a row's status cell what blocks it or what its checks say, as the inbox does", async () => {
    const entry = rows.find((row) => row.checkRuns?.length)!;
    const failing = { ...entry, ref: { ...entry.ref, number: 1, url: `${entry.ref.url}-1` }, checks: "failing" as const, checkRuns: [{ name: "unit", status: "failed" as const }] };
    const conflicting = { ...entry, ref: { ...entry.ref, number: 2, url: `${entry.ref.url}-2` }, mergeable: "conflicting" as const };
    const pipeline = vi.fn(async () => ({}));
    const listMany = vi.fn(async () => ({ lists: [{ service: "github" as const, host: "github.com", repo: "cli/cli", entries: [failing, conflicting], truncated: false, limit: 100, workspaces: ["/cli"] }], failures: [] }));
    render(<TestThreadStore threads={[]} projects={[]}><PullRequestListView surface="page" params={{ scope: "all" }} actions={actions()} client={{ listMany, pipeline } as unknown as PullRequestClient} open={vi.fn()} /></TestThreadStore>);
    const first = await screen.findByRole("button", { name: `#1 ${entry.title}` });
    expect(first.querySelector(".rv-status")?.textContent).toBe("1 check failed");
    expect(screen.getByRole("button", { name: `#2 ${entry.title}` }).querySelector(".rv-status")?.textContent).toBe("Conflicts");
    expect(pipeline).not.toHaveBeenCalled();
  });

  it("lists every project across hosts, each row with its repository and its host's own viewer", async () => {
    const gitlab = { ...rows[0]!, ref: { ...rows[0]!.ref, service: "gitlab" as const, host: "gitlab.com", repo: "acme/tools", number: 3, url: "https://gitlab.com/acme/tools/-/merge_requests/3" }, author: { login: "mona" }, stack: { number: 9, size: 3, position: 2 } };
    const client = {
      list: vi.fn(async () => { throw new Error("not in this test"); }),
      listMany: vi.fn(async () => ({
        lists: [
          { service: "github" as const, host: "github.com", repo: "cli/cli", viewer: "BagToad", entries: rows.slice(0, 2), truncated: false, limit: 100, workspaces: ["/cli"] },
          { service: "gitlab" as const, host: "gitlab.com", repo: "acme/tools", viewer: "mona", entries: [gitlab], truncated: false, limit: 100, workspaces: ["/tools"] },
        ],
        failures: [{ workspace: "/scratch", message: "gh is not signed in." }],
      })),
    } as unknown as PullRequestClient;
    const open = vi.fn();
    const projects = [
      { path: "/cli", workspaceId: "/cli", name: "cli", lastOpenedAt: 1 },
      { path: "/tools", workspaceId: "/tools", name: "tools", lastOpenedAt: 2 },
      { path: "/scratch", workspaceId: "/scratch", name: "scratch", lastOpenedAt: 3 },
    ];
    render(<TestThreadStore threads={[]} projects={projects}><PullRequestListView surface="page" params={{ scope: "all" }} actions={actions()} client={client} open={open} /></TestThreadStore>);
    const authored = await screen.findByRole("region", { name: "Authored" });
    expect(client.listMany).toHaveBeenCalledWith({ workspaces: ["/cli", "/tools", "/scratch"], state: "open", limit: 100 });
    // mona is the viewer on GitLab, so her request counts as her own.
    expect(within(authored).getAllByRole("button").map((row) => row.getAttribute("aria-label"))).toContain("!3 " + gitlab.title);
    expect(screen.getByRole("button", { name: "Projects: All projects" }).textContent).toContain("All projects · 2 repositories");
    expect(screen.getByText("acme/tools")).toBeTruthy();
    expect(screen.getByLabelText("Stack layer 2 of 3")).toBeTruthy();
    expect(screen.queryByText("Not listed:")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Details" }));
    expect((await screen.findByRole("dialog", { name: "Projects not read" })).textContent).toBe("scratchgh is not signed in.");
    expect(document.querySelector(".rv-footer")?.textContent).toBe("1 project not readDetails");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Projects not read" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /^!3 /u }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ ref: expect.objectContaining({ number: 3 }) }), "/tools");

    // Grouped by project in the order of their first row, each named as the project list names it.
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Group by" })).getByRole("radio", { name: "Project" }));
    expect(screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"))).toEqual(["tools", "cli"]);

    fireEvent.click(screen.getByRole("button", { name: "Filter pull requests" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Site/u }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "gitlab.com" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^#14485 /u })).toBeNull());
    expect(screen.getByRole("button", { name: /^!3 /u })).toBeTruthy();
  });


  it("lists the project menu in the rail's order and follows a change of it", async () => {
    const client = {
      listMany: vi.fn(async () => ({ lists: [{ service: "github" as const, host: "github.com", repo: "cli/cli", entries: rows.slice(0, 1), truncated: false, limit: 100, workspaces: ["/a"] }], failures: [] })),
    } as unknown as PullRequestClient;
    const projects = ["a", "b", "c"].map((name, index) => ({ path: `/${name}`, workspaceId: `/${name}`, name, lastOpenedAt: index }));
    let reversed = true;
    const listeners = new Set<() => void>();
    const source = new ProjectOrderSource();
    source.set({
      order: (list) => reversed ? [...list].reverse() : [...list],
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    });
    render(<TestThreadStore threads={[]} projects={projects}><PullRequestListView surface="page" params={{ scope: "all" }} actions={actions()} client={client} open={vi.fn()} projectOrder={source} /></TestThreadStore>);
    const menu = async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^Projects:/u }));
      const items = (await screen.findAllByRole("menuitemradio")).map((item) => item.textContent ?? "");
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      return items;
    };
    const names = async () => (await menu()).map((label) => label.split("/")[0]!.trim());
    expect(await names()).toEqual(["All projects", "c", "b", "a"]);
    reversed = false;
    act(() => { for (const listener of [...listeners]) listener(); });
    expect(await names()).toEqual(["All projects", "a", "b", "c"]);
  });

  it("reads the labels filter as checkboxes, since several labels can be on at once", async () => {
    const client = listClient((input) => ({ service: "github", host: "github.com", repo: "cli/cli", viewer: "BagToad", entries: rows.filter((row) => input.state === "all" || row.state === input.state), truncated: false, limit: input.limit }));
    render(<PullRequestListView params={{ workspace: "/project" }} handle={handle()} actions={actions()} client={client} open={vi.fn()} />);
    await screen.findByRole("region", { name: "Authored" });
    const openLabels = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Filter pull requests" }));
      fireEvent.click(screen.getByRole("menuitem", { name: /^Labels/u }));
      return screen.findByRole("menuitemcheckbox", { name: /^go/u });
    };
    expect((await openLabels()).getAttribute("aria-checked")).toBe("false");
    // The menu offers no radio item for the labels (the other filters do).
    expect(screen.queryAllByRole("menuitemradio", { name: /^(go|ready-for-review)/u })).toHaveLength(0);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /^go/u }));
    await openLabels();
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /^ready-for-review/u }));
    await openLabels();
    expect(screen.getByRole("menuitemcheckbox", { name: /^go/u }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemcheckbox", { name: /^ready-for-review/u }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemcheckbox", { name: /^blocked/u }).getAttribute("aria-checked")).toBe("false");
  });

  it("groups the viewer's own work first, sorts, filters by typed qualifiers and opens a row", async () => {
    const client = listClient((input) => ({ service: "github", host: "github.com", repo: "cli/cli", viewer: "BagToad", entries: rows.filter((row) => input.state === "all" || row.state === input.state), truncated: false, limit: input.limit }));
    const open = vi.fn();
    const tab = handle();
    render(<PullRequestListView params={{ workspace: "/project" }} handle={tab} actions={actions()} client={client} open={open} />);
    const authored = await screen.findByRole("region", { name: "Authored" });
    expect(within(authored).getAllByRole("button").map((row) => row.getAttribute("aria-label"))).toEqual([expect.stringMatching(/^#14475 /u)]);
    expect(within(screen.getByRole("region", { name: "Others" })).getAllByRole("button")).toHaveLength(3);
    expect(client.list).toHaveBeenCalledWith({ workspace: "/project", state: "open", limit: 100 });
    await waitFor(() => expect(tab.setTitle).toHaveBeenCalledWith("PRs · cli"));

    fireEvent.click(screen.getByRole("button", { name: "Sort pull requests" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Blocked on me/u }));
    expect(screen.getByRole("button", { name: "Sort pull requests" }).textContent).toContain("Blocked on me");

    fireEvent.change(screen.getByRole("searchbox", { name: "Search pull requests" }), { target: { value: "label:blocked" } });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Authored" })).toBeNull());
    const shown = screen.getAllByRole("button", { name: /^#\d+ /u });
    expect(shown.map((row) => row.getAttribute("aria-label"))).toEqual([expect.stringMatching(/^#14474 /u)]);
    fireEvent.click(shown[0]!);
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ ref: expect.objectContaining({ number: 14474 }) }), "/project");

    fireEvent.click(screen.getByRole("radio", { name: "Merged" }));
    await waitFor(() => expect(client.list).toHaveBeenLastCalledWith({ workspace: "/project", state: "merged", limit: 100 }));
  });

  it("opens a row's page in the browser on a middle click or with ⌘ or Ctrl, instead of the view", async () => {
    const client = listClient((input) => ({ service: "github", host: "github.com", repo: "cli/cli", viewer: "BagToad", entries: rows.filter((row) => input.state === "all" || row.state === input.state), truncated: false, limit: input.limit }));
    const open = vi.fn();
    const routes = actions();
    render(<PullRequestListView params={{ workspace: "/project" }} handle={handle()} actions={routes} client={client} open={open} />);
    const row = (await screen.findAllByRole("button", { name: /^#\d+ / }))[0]!;
    const url = rows.find((entry) => row.getAttribute("aria-label")?.startsWith(`#${entry.ref.number} `))!.ref.url;
    fireEvent.click(row, { metaKey: true });
    fireEvent.click(row, { ctrlKey: true });
    fireEvent(row, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    expect(vi.mocked(routes.openExternal).mock.calls).toEqual([[url], [url], [url]]);
    expect(open).not.toHaveBeenCalled();
  });

  it("loads more rows of the same question, and says when the host cannot be read", async () => {
    let fail = false;
    const client = listClient((input) => {
      if (fail) throw new Error("GitHub CLI (gh) is not signed in.");
      return { service: "github", host: "github.com", repo: "cli/cli", entries: rows.slice(0, input.limit === 100 ? 2 : 4), truncated: input.limit === 100, limit: input.limit };
    });
    render(<PullRequestListView params={{}} handle={handle()} actions={actions()} client={client} open={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more pull requests" }));
    await waitFor(() => expect(client.list).toHaveBeenLastCalledWith({ state: "open", limit: 200 }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^#\d+ /u })).toHaveLength(4));
    fail = true;
    fireEvent.click(screen.getByRole("button", { name: "Refresh pull requests" }));
    expect((await screen.findByRole("alert")).textContent).toContain("not signed in");
  });
});

describe("linking", () => {
  it("reads what the dialog's input names", () => {
    expect(readLinkInput("")).toBeUndefined();
    expect(readLinkInput("#12")).toEqual({ kind: "number", label: "#12 in this thread's repository" });
    expect(readLinkInput("!12")).toEqual({ kind: "number", label: "!12 in this thread's repository" });
    expect(readLinkInput("https://gitlab.com/g/p/-/merge_requests/3")).toEqual({ kind: "url", label: "gitlab.com/g/p !3" });
    expect(readLinkInput("https://github.com/o/r/issues/3")).toEqual({ kind: "invalid" });
    expect(readLinkInput("#0")).toEqual({ kind: "invalid" });
  });

  it("reloads a thread's links when the host says they changed", async () => {
    const link: ThreadPullRequestLink = { url: "https://github.com/o/r/pull/1", service: "github", host: "github.com", repo: "o/r", number: 1, source: "agent", linkedAt: 1 };
    let changed: ((threadId: string) => void) | undefined;
    let answer: ThreadPullRequestLink[] = [];
    const store = new ThreadLinkRows({ links: vi.fn(async () => answer), onLinksChanged: (listener) => { changed = listener; return () => undefined; } });
    store.ensure("t1");
    await waitFor(() => expect(store.get("t1")).toEqual([]));
    answer = [link];
    changed!("t1");
    await waitFor(() => expect(store.get("t1")).toEqual([link]));
  });
});

describe("hiding whitespace", () => {
  const diff = (lines: UiFileDiff["hunks"][number]["lines"]): UiFileDiff => ({
    path: "a.ts",
    added: lines.filter((line) => line.kind === "added").length,
    removed: lines.filter((line) => line.kind === "removed").length,
    hunks: [{ header: "@@ -1,3 +1,3 @@", lines }],
  });

  it("turns lines that changed only in whitespace into context and keeps real changes", () => {
    const hidden = hideWhitespace(diff([
      { kind: "removed", oldLine: 1, text: "if (a) {" },
      { kind: "removed", oldLine: 2, text: "  call(a)" },
      { kind: "added", newLine: 1, text: "if (a)  {" },
      { kind: "added", newLine: 2, text: "    call(a)" },
      { kind: "added", newLine: 3, text: "    other()" },
    ]));
    expect(hidden.hunks[0]!.lines).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: "if (a)  {" },
      { kind: "context", oldLine: 2, newLine: 2, text: "    call(a)" },
      { kind: "added", newLine: 3, text: "    other()" },
    ]);
    expect([hidden.added, hidden.removed]).toEqual([1, 0]);
  });

  it("says so when every change was whitespace, and leaves a real diff alone", () => {
    expect(hideWhitespace(diff([{ kind: "removed", oldLine: 1, text: "a\t" }, { kind: "added", newLine: 1, text: "a" }])).note).toBe("Only whitespace changed in this file.");
    const real = diff([{ kind: "removed", oldLine: 1, text: "a" }, { kind: "added", newLine: 1, text: "b" }]);
    expect(hideWhitespace(real)).toBe(real);
  });
});

describe("proactive panels", () => {
  it("opens the diff for a turn of at least 3 files or 50 lines", () => {
    const file = (added: number, removed = 0) => ({ path: `f${added}`, name: `f${added}`, directory: "", status: "modified" as const, added, removed });
    expect(worthShowing({ files: [file(1), file(1)], added: 2, removed: 0 })).toBe(false);
    expect(worthShowing({ files: [file(1), file(1), file(1)], added: 3, removed: 0 })).toBe(true);
    expect(worthShowing({ files: [file(30, 20)], added: 30, removed: 20 })).toBe(true);
  });

  it("counts a request as new only after the first look at its thread", () => {
    const watcher = new LinkWatcher();
    expect(watcher.observe("t1", ["a"])).toEqual([]);
    expect(watcher.observe("t1", ["a", "b"])).toEqual(["b"]);
    expect(watcher.observe("t1", ["b"])).toEqual([]);
    expect(watcher.observe("t2", ["c"])).toEqual([]);
  });
});

describe("projects on other machines", () => {
  const project = (id: string) => ({ path: id, workspaceId: id, name: id.slice(1), lastOpenedAt: 1 });
  const rex = { id: "host-rex", name: "rex" };
  const list = (repo: string) => ({ service: "github" as const, host: "github.com", repo, entries: [], truncated: false, limit: 100, workspaces: [`/${repo}`] });

  it("are listed by the machine their threads run on", () => {
    const machines = projectsByMachine([project("/tau"), project("/satchel")], [{ workspaceId: "/satchel", machine: rex }, { workspaceId: "/tau" }]);
    expect([...machines]).toEqual([["", { name: "", workspaces: ["/tau"] }], ["host-rex", { name: "rex", workspaces: ["/satchel"] }]]);
  });

  it("joins every machine's answer, a repository once, and names a machine that does not answer", async () => {
    const machines = new Map([["", { name: "", workspaces: ["/tau"] }], ["host-rex", { name: "rex", workspaces: ["/satchel", "/tau-copy"] }], ["host-off", { name: "off", workspaces: ["/far"] }]]);
    const client = {
      listMany: vi.fn(async () => ({ lists: [list("tau")], failures: [] })),
      listManyOn: vi.fn(async (machine: string) => {
        if (machine === "host-off") throw new Error("not connected");
        return { lists: [list("satchel"), list("tau")], failures: [] };
      }),
    } as unknown as PullRequestClient;
    const answer = await listAcrossMachines(client, machines, { state: "open", limit: 100 });
    expect(client.listManyOn).toHaveBeenCalledWith("host-rex", { state: "open", limit: 100, workspaces: ["/satchel", "/tau-copy"] });
    // Another machine's rows open without a project of this host.
    expect(answer.lists.map((entry) => [entry.repo, entry.workspaces])).toEqual([["tau", ["/tau"]], ["satchel", []]]);
    expect(answer.failures).toEqual([{ workspace: "/far", message: "off did not answer: not connected" }]);
  });

  it("are failures where the window reaches no other machine", async () => {
    const client = { listMany: vi.fn(async () => ({ lists: [], failures: [] })) } as unknown as PullRequestClient;
    const answer = await listAcrossMachines(client, new Map([["host-rex", { name: "rex", workspaces: ["/satchel"] }]]), { state: "open", limit: 100 });
    expect(answer.failures).toEqual([{ workspace: "/satchel", message: "Its threads run on rex, which this window does not reach." }]);
  });
});
