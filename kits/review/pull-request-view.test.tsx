// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientStorage, PreferencesStore, StageTabHandle, UiReviewRequest, WorkbenchActions } from "tau";
import { PendingReviewStore } from "./pending-review.js";
import type { ComposerContextChips, PullRequestDetail, PullRequestFiles, PullRequestStack } from "./protocol.js";
import { PullRequestCache, OFFLINE_REASON } from "./pull-request-cache.js";
import { pullRequestClient } from "./pull-request-client.js";
import type { PullRequestClient } from "./pull-request-client.js";
import { parseGitHubDetail, parseGitHubThreads, parseRequestUrl, parseUnifiedDiff } from "./pull-request-json.js";
import type { PullRequestTabParams } from "./pull-request-logic.js";
import { PullRequestView } from "./pull-request-view.js";
import { GUIDE_ENABLED_OPTION } from "./guide-protocol.js";
import { fakeGuideClient, sampleGuide } from "./guide-test-support.js";
import { guideProgress } from "./guide-tour.js";
import { REVIEW_HOST_EXTENSION_ID, THREAD_PULL_REQUESTS_TAB } from "./protocol.js";
import { RowRequests } from "./requests.js";
import { ThreadLinkRows } from "./thread-links-store.js";
import { TestThreadStore } from "../../src/renderer/test-support/test-providers.js";
import { interactionFiles } from "./file-interaction-test-support.js";
import { createMemoryStorage, setClientStorage } from "../../src/renderer/test-support/kit-harness.js";
import { HostClientProvider } from "../../src/renderer/test-support/kit-harness.js";
import { createFakeHostClient } from "../../src/renderer/test-support/fake-host-client.js";

afterEach(cleanup);

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const REF = parseRequestUrl("https://github.com/acme/tau/pull/7")!;
const FIRST_COMMENT = (JSON.parse(fixture("gh-pr-view-discussed.json")) as { comments: Array<{ body: string }> }).comments[0]!.body.trim();
const PARAMS = { url: REF.url, number: 7, service: "github" as const, workspace: "/project" };

function fakeClient(overrides: Partial<PullRequestClient> = {}): PullRequestClient {
  const detail = parseGitHubDetail(REF, fixture("gh-pr-view-discussed.json"));
  const { threads, viewed } = parseGitHubThreads(fixture("gh-pr-threads-discussed.json"));
  const entries = parseUnifiedDiff(fixture("gh-pr-diff.patch"));
  const files: PullRequestFiles = {
    files: entries.map((entry) => ({ ...entry.file, viewed: viewed.get(entry.file.path) ?? "unviewed" })),
    diffs: entries.map((entry) => entry.diff),
    viewedOn: "host",
  };
  return {
    view: vi.fn(async () => detail),
    checks: vi.fn(async () => detail.checks),
    pipeline: vi.fn(async () => ({})),
    threads: vi.fn(async () => threads),
    files: vi.fn(async () => files),
    file: vi.fn(async () => { throw new Error("not in this test"); }),
    comment: vi.fn(async () => undefined),
    update: vi.fn(async (_url: string, input: { title?: string; body?: string }): Promise<PullRequestDetail> => ({ ...detail, ...(input.title ? { title: input.title } : {}), ...(input.body !== undefined ? { body: input.body } : {}) })),
    viewed: vi.fn(async (_url: string, _path: string, value: boolean) => value ? "viewed" as const : "unviewed" as const),
    review: vi.fn(async () => detail),
    resolve: vi.fn(async (_url: string, id: string, resolved: boolean) => threads.map((thread) => thread.id === id ? { ...thread, resolved } : thread)),
    editComment: vi.fn(async () => undefined),
    reviewers: vi.fn(async () => detail),
    labels: vi.fn(async () => detail),
    candidates: vi.fn(async () => ({ labels: [{ name: "bug" }, { name: "enhancement" }], reviewers: ["octo", "mona", "lisa"] })),
    list: vi.fn(async () => { throw new Error("not in this test"); }),
    links: vi.fn(async () => []),
    link: vi.fn(async (_thread: string, url: string) => ({ link: { url, service: "github" as const, host: "github.com", repo: "acme/tau", number: 7, source: "user" as const, linkedAt: 1 }, alreadyLinked: false })),
    unlink: vi.fn(async () => true),
    listMany: vi.fn(async () => ({ lists: [], failures: [] })),
    action: vi.fn(async () => { throw new Error("not in this test"); }),
    stack: vi.fn(async () => null),
    stackAction: vi.fn(async () => { throw new Error("not in this test"); }),
    linkedThreads: vi.fn(async () => []),
    onLinksChanged: () => () => undefined,
    ...overrides,
  };
}

/** A client storage in memory, as a test's own. */
function memoryStorage(): ClientStorage {
  const values = new Map<string, string>();
  return { get: (key) => values.get(key) ?? null, set: (key, value) => { values.set(key, value); }, remove: (key) => { values.delete(key); }, keys: () => [...values.keys()] };
}

/** The two options the view reads, and nothing else of the store. */
function preferences(): PreferencesStore {
  const options = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  let snapshot = {};
  return {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot: () => snapshot,
    optionValue: (_extension: string, id: string, fallback: unknown) => options.has(id) ? options.get(id) : fallback,
    setOption: (_extension: string, id: string, value: unknown) => { options.set(id, value); snapshot = {}; for (const listener of listeners) listener(); },
  } as unknown as PreferencesStore;
}

function actions(): WorkbenchActions {
  return {
    activeThread: () => ({ sessionId: "thread-1", cwd: "/project", draftPending: false }),
    openStageTab: vi.fn(() => "tab"),
    switchSession: vi.fn(async () => true),
    openExternal: vi.fn(),
    notify: vi.fn(),
    focusComposer: vi.fn(),
    composerDraft: () => "",
    copyText: vi.fn(async () => undefined),
  } as unknown as WorkbenchActions;
}

function handle(): StageTabHandle {
  return { id: "ext:review.pull-request:7", setTitle: vi.fn(), setDirty: vi.fn(), onClose: () => () => undefined };
}

const THREADS = [
  { id: "thread-1", path: "/sessions/one.jsonl", title: "Ship the output helper", modifiedAt: 3, projectPath: "/project", projectName: "tau", messageCount: 4 },
  { id: "thread-2", path: "/sessions/two.jsonl", title: "Review the terminal", modifiedAt: 2, projectPath: "/other", projectName: "docs", messageCount: 2 },
];

function renderView(client = fakeClient(), chips?: ComposerContextChips, readOnly = false, params: PullRequestTabParams = PARAMS) {
  const rows = new RowRequests(async () => undefined);
  const workbench = actions();
  const tab = handle();
  const storage = memoryStorage();
  const shared = { links: new ThreadLinkRows(client), pending: new PendingReviewStore(() => storage, () => `held-${storage.keys().length}-${Math.random()}`), preferences: preferences() };
  const view = <TestThreadStore threads={THREADS}><PullRequestView params={params} handle={tab} actions={workbench} client={client} chips={() => chips} rows={rows} shared={shared} /></TestThreadStore>;
  render(readOnly ? <HostClientProvider client={createFakeHostClient({ isReadOnly: () => true })}>{view}</HostClientProvider> : view);
  return { client, rows, workbench, tab, shared };
}

describe("the pull-request view", () => {
  it("returns to the originating thread overview, including while the provider is still loading", async () => {
    let finish!: (detail: PullRequestDetail) => void;
    const waiting = new Promise<PullRequestDetail>((resolve) => { finish = resolve; });
    const fromThread = { threadId: "origin-thread", workspace: "/source", branchUrl: REF.url, scrollTop: 160 };
    const { workbench } = renderView(fakeClient({ view: vi.fn(() => waiting) }), undefined, false, { ...PARAMS, fromThread });
    fireEvent.click(screen.getByRole("button", { name: "Back to thread pull requests" }));
    expect(workbench.openStageTab).toHaveBeenCalledWith(THREAD_PULL_REQUESTS_TAB, fromThread, { key: "thread-pull-requests:origin-thread" });
    await act(async () => finish(parseGitHubDetail(REF, fixture("gh-pr-view-discussed.json"))));
    await screen.findByRole("heading", { name: "Add the output helper" });
    const back = screen.getByRole("button", { name: "Back to thread pull requests" });
    expect(back.closest(".pr-head-row")!.firstElementChild).toBe(back);
    fireEvent.click(back);
    expect(workbench.openStageTab).toHaveBeenCalledTimes(2);
  });

  it("distinguishes an individual approval from GitHub's review requirement and explains it before submission", async () => {
    const raw = JSON.parse(fixture("gh-pr-view-discussed.json"));
    const detail = parseGitHubDetail(REF, JSON.stringify({
      ...raw, reviewDecision: "REVIEW_REQUIRED", latestReviews: [{ author: { login: "octocat" }, state: "APPROVED" }],
    }));
    renderView(fakeClient({ view: vi.fn(async () => ({ ...detail, viewer: "Octocat", approvalAdvisory: true })) }));
    expect(await screen.findByText("Review required")).toBeTruthy();
    expect(screen.getByTitle("octocat — Approved")).toBeTruthy();
    expect(screen.getByText(/Your approval is visible/u)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Comment on or review PR #7" }));
    fireEvent.click(screen.getByRole("tab", { name: "Review" }));
    const composer = screen.getByRole("dialog", { name: "Review the pull request" });
    fireEvent.click(within(composer).getByRole("radio", { name: "Approve" }));
    expect(within(composer).getByRole("status").textContent).toContain("write access");
  });

  it("shows the summary: title, branches, reviewers, labels, checks and comments, and names the tab", async () => {
    const { tab, rows } = renderView();
    expect(await screen.findByRole("heading", { name: "Add the output helper" })).toBeTruthy();
    expect(screen.getByText("feat/output")).toBeTruthy();
    expect(screen.getByTitle("mona — Changes requested")).toBeTruthy();
    expect(screen.getByTitle("hubot — Review requested")).toBeTruthy();
    expect(screen.getByText("enhancement")).toBeTruthy();
    expect(screen.getByLabelText("Checks summary").textContent).toContain("1 of 4 failing");
    // Failing checks open their section.
    expect(screen.getByRole("button", { name: /^smoke: Failed/u })).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Comments (6)")).toBeTruthy());
    expect(screen.getByText("The offset counts the chunk's end.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "kits/terminal/output.ts:10" })).toHaveLength(2);
    expect(tab.setTitle).toHaveBeenCalledWith("PR #7 Add the output helper");
    expect(rows.get("/project")).toMatchObject<Partial<UiReviewRequest>>({ number: 7, checks: { passed: 2, failed: 1, pending: 1, total: 4 } });
  });

  it("hides bot comments and says how many, until the filter asks for them; the choice is kept in the preferences", async () => {
    const { shared } = renderView();
    await screen.findByText("Comments (6)");
    expect(screen.queryByText("Coverage 91%.")).toBeNull();
    const filter = screen.getByRole("button", { name: "Filter comments" });
    // The bot's comment and the resolved conversation.
    expect(filter.textContent).toBe("2 hidden");
    fireEvent.click(filter);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Bot comments" }));
    expect(await screen.findByText("Coverage 91%.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Filter comments" }).textContent).toBe("1 hidden");
    fireEvent.click(screen.getByRole("checkbox", { name: "Resolved or dismissed" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Filter comments" }).textContent).toBe("Filter"));
    expect(shared.preferences.optionValue("tau.review", "pr-comments-bots", false)).toBe(true);
    expect(shared.preferences.optionValue("tau.review", "pr-comments-resolved", false)).toBe(true);
  });

  it("says so when the filter hides every comment", async () => {
    const detail = parseGitHubDetail(REF, fixture("gh-pr-view-discussed.json"));
    renderView(fakeClient({ view: vi.fn(async () => ({ ...detail, comments: detail.comments.filter((entry) => entry.author.bot) })), threads: vi.fn(async () => []) }));
    expect(await screen.findByText("The only comment is hidden by the filter.")).toBeTruthy();
  });

  it("draws the checks in one row in the bar, which opens and shows them; so does a tab opened at its checks", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const passing = parseGitHubDetail(REF, fixture("gh-pr-view-discussed.json"));
    const ready = { ...passing, checks: passing.checks.map((check) => ({ ...check, status: "passed" as const })) };
    renderView(fakeClient({ view: vi.fn(async () => ready), checks: vi.fn(async () => ready.checks) }));
    const toggle = () => screen.getByRole("button", { name: "Checks" });
    await waitFor(() => expect(toggle().getAttribute("aria-expanded")).toBe("false"));
    const bar = document.querySelector(".pr-head-row")! as HTMLElement;
    fireEvent.click(within(bar).getByRole("button", { name: /^Checks: /u }));
    await waitFor(() => expect(toggle().getAttribute("aria-expanded")).toBe("true"));
    expect(scroll).toHaveBeenCalled();
    cleanup();
    renderView(fakeClient({ view: vi.fn(async () => ready), checks: vi.fn(async () => ready.checks) }), undefined, false, { ...PARAMS, focus: "checks", at: 1 });
    await waitFor(() => expect(toggle().getAttribute("aria-expanded")).toBe("true"));
  });

  it.each([
    [{ state: "open", draft: false }, "Open", "open"],
    [{ state: "open", draft: true }, "Draft", "draft"],
    [{ state: "merged" }, "Merged", "merged"],
    [{ state: "closed" }, "Closed", "closed"],
  ] as const)("shows the state %j in the header as an icon named %s", async (patch, name, tone) => {
    const detail = { ...parseGitHubDetail(REF, fixture("gh-pr-view-discussed.json")), ...patch };
    renderView(fakeClient({ view: vi.fn(async () => detail) }));
    const header = (await screen.findByRole("heading", { name: "Add the output helper" })).closest(".pr-view")!.querySelector(".pr-head-row")! as HTMLElement;
    const icon = within(header).getByRole("img", { name });
    expect(icon.getAttribute("data-tooltip")).toBe(name);
    expect(icon.classList.contains(tone)).toBe(true);
    expect(header.textContent).not.toMatch(/\b(open|draft|merged|closed)\b/u);
  });

  it("renders the HTML GitHub allows in the description and comments, its details closed", async () => {
    const detail = parseGitHubDetail(REF, fixture("gh-pr-view-dependabot.json"));
    const discussed = parseGitHubDetail(REF, fixture("gh-pr-view-discussed.json"));
    const comment = { ...discussed.comments[0]!, body: "<details><summary>Build log</summary>\n\n<a href=\"https://ci.example/1\">run 1</a> <a href=\"javascript:alert(1)\">bad</a>\n\n</details>\n<img src=x onerror=alert(1)>" };
    renderView(fakeClient({ view: vi.fn(async () => ({ ...detail, comments: [comment] })), threads: vi.fn(async () => []) }));
    const summary = await screen.findByText("Dependabot commands and options");
    const description = summary.closest(".pr-comment-body")!;
    expect(description.textContent).not.toMatch(/<\/?(details|summary|a|blockquote|ul|li|code|br)\b/u);
    const folds = [...description.querySelectorAll("details")];
    expect(folds.map((fold) => fold.querySelector("summary")?.textContent)).toEqual(["Release notes", "Commits", "Release notes", "Dependabot commands and options"]);
    expect(folds.every((fold) => !fold.open)).toBe(true);
    fireEvent.click(folds[0]!.querySelector("summary")!);
    expect(folds[0]!.open).toBe(true);
    expect(within(folds[0]! as HTMLElement).getByRole("link", { name: "#1164" }).getAttribute("href")).toBe("https://redirect.github.com/KnpLabs/php-github-api/issues/1164");
    const log = (await screen.findByText("Build log")).closest("details")!;
    expect(within(log as HTMLElement).getByRole("link", { name: "run 1" }).getAttribute("target")).toBe("_blank");
    expect(within(log as HTMLElement).queryByRole("link", { name: "bad" })).toBeNull();
    expect(log.closest(".pr-comment-body")!.querySelector("img")).toBeNull();
  });

  it("on a device paired Read only, offers reading and disables or leaves out every change", async () => {
    renderView(fakeClient(), undefined, true);
    expect(await screen.findByRole("heading", { name: "Add the output helper" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit title" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit description" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Request a review/u })).toBeNull();
    const link = screen.getByRole("button", { name: "Link to this thread" }) as HTMLButtonElement;
    expect(link.disabled).toBe(true);
    expect(link.getAttribute("data-tooltip")).toMatch(/Read only/u);
    expect((screen.getByRole("button", { name: /Comment on or review/u }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "Code" }));
    const viewed = await screen.findByRole("checkbox", { name: /Viewed|Changed/u }) as HTMLInputElement;
    expect(viewed.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /^Comment on line/u })).toBeNull();
  });

  it("says a rate limit stopped the diff, with its reset time, and offers Retry and Open on the provider", async () => {
    const files = vi.fn()
      .mockRejectedValueOnce(new Error("GitHub's rate limit for github.com is reached; Tau asks again in 5 minutes."))
      .mockResolvedValue((await fakeClient().files(REF.url)));
    const { workbench } = renderView(fakeClient({ files }));
    fireEvent.click(await screen.findByRole("tab", { name: "Code" }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("GitHub rate limit reached")).toBeTruthy();
    expect(alert.textContent).toContain("Try again in about 5 minutes");
    expect(within(alert).getByText(/asks again in 5 minutes/u).tagName).toBe("PRE");
    fireEvent.click(within(alert).getByRole("button", { name: /Open on GitHub/u }));
    expect(workbench.openExternal).toHaveBeenCalledWith(REF.url);
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await screen.findByRole("checkbox", { name: /Viewed|Changed/u });
  });

  it("keeps the plain message for a diff that failed for another reason", async () => {
    renderView(fakeClient({ files: vi.fn(async () => { throw new Error("gh exploded"); }) }));
    fireEvent.click(await screen.findByRole("tab", { name: "Code" }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Could not load the diff")).toBeTruthy();
    expect(within(alert).getByText("gh exploded")).toBeTruthy();
    expect(within(alert).getByRole("button", { name: /Open on GitHub/u })).toBeTruthy();
  });

  it("on a phone keeps the header to the number, state, merge control and More, and moves the rest into More", async () => {
    document.body.dataset.profile = "compact";
    try {
      const { workbench } = renderView();
      expect(await screen.findByRole("heading", { name: "Add the output helper" })).toBeTruthy();
      for (const name of ["Copy link", "Link to this thread", /^Refresh PR/u, /to the composer$/u]) expect(screen.queryByRole("button", { name })).toBeNull();
      // The checkout command and the branch name are copied from More, not from the text.
      expect(screen.queryByRole("button", { name: /checkout/u })).toBeNull();
      expect(screen.getByText("feat/output").tagName).toBe("SPAN");
      fireEvent.click(screen.getByRole("button", { name: "More pull request actions" }));
      const sheet = await screen.findByRole("dialog", { name: "More pull request actions" });
      const labels = within(sheet).getAllByRole("button").filter((item) => item.getAttribute("aria-label") !== "Close").map((item) => item.textContent);
      expect(labels.slice(0, 6)).toEqual(["Refresh", "Copy link", "Copy branch name", "Copy checkout command", "Add to the composer", "Link to this thread"]);
      fireEvent.click(within(sheet).getByRole("button", { name: "Copy link" }));
      expect(workbench.copyText).toHaveBeenCalledWith(REF.url);
      await waitFor(() => expect(workbench.notify).toHaveBeenCalledWith("Copied the link."));
      // Comment or review sits in a bar under the body, not over it.
      expect(screen.queryByRole("button", { name: /Comment on or review/u })).toBeNull();
      expect(screen.getByRole("button", { name: "Comment or review" }).closest("footer")?.className).toBe("pr-comment-bar");
    } finally {
      delete document.body.dataset.profile;
    }
  });

  it("on a phone paired Read only, disables the comment bar and says why", async () => {
    document.body.dataset.profile = "compact";
    try {
      renderView(fakeClient(), undefined, true);
      expect(await screen.findByRole("heading", { name: "Add the output helper" })).toBeTruthy();
      expect((screen.getByRole("button", { name: "Comment or review" }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText(/Read only/u).closest("footer")?.className).toBe("pr-comment-bar");
    } finally {
      delete document.body.dataset.profile;
    }
  });

  it("says what went wrong when the request cannot be read, and retries", async () => {
    let fail = true;
    const client = fakeClient({ view: vi.fn(async () => { if (fail) throw new Error("GitHub CLI (gh) is not signed in."); return parseGitHubDetail(REF, fixture("gh-pr-view-discussed.json")); }) });
    renderView(client);
    expect((await screen.findByRole("alert")).textContent).toContain("not signed in");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Add the output helper" })).toBeTruthy();
  });

  it("edits the title with Enter and the description with ⌘↵", async () => {
    const { client } = renderView();
    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
    const title = screen.getByRole("textbox", { name: "Title" });
    fireEvent.change(title, { target: { value: "Replay output once" } });
    fireEvent.keyDown(title, { key: "Enter" });
    await waitFor(() => expect(client.update).toHaveBeenCalledWith(REF.url, { title: "Replay output once" }));
    expect(await screen.findByRole("heading", { name: "Replay output once" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    const body = screen.getByRole("textbox", { name: "Description" });
    fireEvent.change(body, { target: { value: "Now it replays once." } });
    fireEvent.keyDown(body, { key: "Enter", metaKey: true });
    await waitFor(() => expect(client.update).toHaveBeenCalledWith(REF.url, { body: "Now it replays once." }));
  });

  it("posts a comment on the request from the floating composer", async () => {
    const { client } = renderView();
    fireEvent.click(await screen.findByRole("button", { name: "Comment on or review PR #7" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "Thanks!" } });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(client.comment).toHaveBeenCalledWith(REF.url, { body: "Thanks!" }));
  });

  it("lists the timeline newest first and flips it", async () => {
    renderView();
    fireEvent.click(await screen.findByRole("tab", { name: "Timeline" }));
    const timeline = await screen.findByRole("list", { name: "PR #7 timeline" });
    const rows = () => within(timeline).getAllByRole("listitem").map((row) => row.className.split(" ")[1]);
    expect(rows()).toEqual(["verdict", "conversation", "lifecycle", "commit"]);
    fireEvent.click(screen.getByRole("button", { name: "Newest first" }));
    expect(rows()).toEqual(["commit", "lifecycle", "conversation", "verdict"]);
  });

  it("draws a thread under its line, replies to it, marks a file viewed and comments on a line", async () => {
    const chips = { addChip: vi.fn(() => "chip"), removeChip: vi.fn() };
    const { client } = renderView(fakeClient(), chips);
    await screen.findByRole("heading", { name: "Add the output helper" });
    fireEvent.click(screen.getByRole("tab", { name: "Code" }));
    await waitFor(() => expect(client.files).toHaveBeenCalled());

    fireEvent.click(await screen.findByRole("button", { name: /output\.ts/u }));
    const thread = await screen.findByRole("region", { name: "Conversation on kits/terminal/output.ts:10" });
    expect(within(thread).getByText("The offset counts the chunk's end.")).toBeTruthy();
    // The outdated thread is listed apart from the diff.
    expect(screen.getByText(/Conversations not on the current diff \(1\)/u)).toBeTruthy();

    fireEvent.click(within(thread).getByRole("button", { name: "Reply" }));
    fireEvent.change(within(thread).getByRole("textbox", { name: "Reply to this conversation" }), { target: { value: "Renamed." } });
    fireEvent.keyDown(within(thread).getByRole("textbox", { name: "Reply to this conversation" }), { key: "Enter", metaKey: true });
    await waitFor(() => expect(client.comment).toHaveBeenCalledWith(REF.url, { threadId: "PRRT_1", body: "Renamed." }));

    fireEvent.click(within(thread).getByRole("button", { name: "Send conversation to composer" }));
    expect(chips.addChip).toHaveBeenCalledWith(expect.objectContaining({ kind: "text-excerpt", label: "Thread on output.ts:10" }));

    // GitHub dismissed the earlier mark: the file changed since.
    const viewed = screen.getByRole("checkbox", { name: "Changed" });
    expect(viewed.closest("label")?.textContent).toBe("Changed");
    await act(async () => { fireEvent.click(viewed); });
    await waitFor(() => expect(client.viewed).toHaveBeenCalledWith(REF.url, "kits/terminal/output.ts", true));

    fireEvent.click(screen.getByRole("button", { name: /output\.ts/u }));
    fireEvent.click(await screen.findByRole("button", { name: "Comment on line 3" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Comment on line 3" }), { target: { value: "Name this." } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(client.comment).toHaveBeenCalledWith(REF.url, { path: "kits/terminal/output.ts", line: 3, side: "new", body: "Name this." }));
  });

  it("expands the unchanged lines around a change from the file at the head, without a comment button on them", async () => {
    const text = Array.from({ length: 300 }, (_unused, index) => `readme line ${index + 1}`).join("\n");
    const file = vi.fn(async (_url: string, path: string) => ({ path, sha: "abc", text }));
    renderView(fakeClient({ file }));
    await screen.findByRole("heading", { name: "Add the output helper" });
    fireEvent.click(screen.getByRole("tab", { name: "Code" }));
    fireEvent.click(await screen.findByRole("button", { name: /README\.md/u }));
    fireEvent.click(await screen.findByRole("button", { name: "262 unchanged lines" }));
    await waitFor(() => expect(file).toHaveBeenCalledWith(REF.url, "README.md"));
    expect(await screen.findByText("readme line 1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "262 unchanged lines" })).toBeNull();
    // Only the lines of the diff can be commented on.
    expect(screen.queryByRole("button", { name: "Comment on line 1" })).toBeNull();
    expect(file).toHaveBeenCalledTimes(1);
  });

  it("says why the unchanged lines could not be read, and tries again on the next click", async () => {
    const file = vi.fn(async (_url: string, path: string) => {
      if (file.mock.calls.length === 1) throw new Error("README.md is a binary file.");
      return { path, sha: "abc", text: "one\ntwo" };
    });
    renderView(fakeClient({ file }));
    await screen.findByRole("heading", { name: "Add the output helper" });
    fireEvent.click(screen.getByRole("tab", { name: "Code" }));
    fireEvent.click(await screen.findByRole("button", { name: /README\.md/u }));
    fireEvent.click(await screen.findByRole("button", { name: "262 unchanged lines" }));
    expect((await screen.findByRole("alert")).textContent).toBe("README.md is a binary file.");
    fireEvent.click(screen.getByRole("button", { name: "262 unchanged lines" }));
    await waitFor(() => expect(file).toHaveBeenCalledTimes(2));
  });

  it("finds text across every file of the request with Cmd+F, and a match in another file selects it", async () => {
    renderView();
    await screen.findByRole("heading", { name: "Add the output helper" });
    fireEvent.click(screen.getByRole("tab", { name: "Code" }));
    fireEvent.click(await screen.findByRole("button", { name: /README\.md/u }));
    const diff = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(".diff-scroll");
      if (!element) throw new Error("no diff yet");
      return element;
    });
    fireEvent.keyDown(diff, { key: "f", metaKey: true });
    fireEvent.change(await screen.findByRole("textbox", { name: "Find in diff" }), { target: { value: "unseenOutput" } });
    await waitFor(() => expect(screen.getByRole("status", { name: "" }).textContent).toBe("1 of 1"));
    // The only match is in output.ts, which was not on screen.
    await waitFor(() => expect(screen.getByRole("button", { name: /output\.ts/u }).getAttribute("aria-current")).toBe("true"));
    expect(document.querySelector(".pr-file-header strong")?.textContent).toBe("output.ts");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Find in diff" }), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Find in diff" })).toBeNull();
  });

  it("holds line comments for a review and submits them with a verdict in one step", async () => {
    const { client, shared } = renderView();
    await screen.findByRole("heading", { name: "Add the output helper" });
    fireEvent.click(screen.getByRole("tab", { name: "Code" }));
    fireEvent.click(await screen.findByRole("button", { name: /output\.ts/u }));
    fireEvent.click(await screen.findByRole("button", { name: "Comment on line 3" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Comment on line 3" }), { target: { value: "Name this." } });
    fireEvent.click(screen.getByRole("button", { name: "Add to review" }));
    expect(await screen.findByLabelText("Pending comment on line 3")).toBeTruthy();
    expect(client.comment).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Comment on or review PR #7" }));
    const composer = screen.getByRole("dialog", { name: "Review the pull request" });
    expect(within(composer).getByRole("list", { name: "Line comments in this review" }).textContent).toContain("Name this.");
    fireEvent.click(within(composer).getByRole("radio", { name: "Request changes" }));
    fireEvent.change(within(composer).getByRole("textbox", { name: "Review summary" }), { target: { value: "One thing." } });
    fireEvent.click(within(composer).getByRole("button", { name: "Submit review (1)" }));
    await waitFor(() => expect(client.review).toHaveBeenCalledWith(REF.url, {
      event: "request-changes",
      body: "One thing.",
      comments: [expect.objectContaining({ path: "kits/terminal/output.ts", line: 3, side: "new", body: "Name this." })],
    }));
    await waitFor(() => expect(shared.pending.comments(REF.url)).toEqual([]));
  });

  it("resolves a conversation, hides whitespace changes and links the request to the thread", async () => {
    const { client, shared } = renderView();
    await screen.findByRole("heading", { name: "Add the output helper" });
    fireEvent.click(screen.getByRole("button", { name: "Link to this thread" }));
    await waitFor(() => expect(client.link).toHaveBeenCalledWith("thread-1", REF.url, "/project"));

    fireEvent.click(screen.getByRole("tab", { name: "Code" }));
    fireEvent.click(await screen.findByRole("button", { name: /output\.ts/u }));
    const thread = await screen.findByRole("region", { name: "Conversation on kits/terminal/output.ts:10" });
    fireEvent.click(within(thread).getByRole("button", { name: "Resolve" }));
    await waitFor(() => expect(client.resolve).toHaveBeenCalledWith(REF.url, "PRRT_1", true));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Conversation on kits/terminal/output.ts:10" })).getByRole("button", { name: "Unresolve" })).toBeTruthy());

    fireEvent.click(screen.getByRole("checkbox", { name: "Hide whitespace" }));
    expect(shared.preferences.optionValue("tau.review", "diff-ignore-whitespace", false)).toBe(true);
  });

  it("offers to edit only the signed-in account's own comments, and changes labels", async () => {
    const detail = { ...parseGitHubDetail(REF, fixture("gh-pr-view-discussed.json")), viewer: "octo" };
    const { client } = renderView(fakeClient({ view: vi.fn(async () => detail) }));
    await waitFor(() => expect(screen.getByText("Comments (6)")).toBeTruthy());
    // octo wrote one comment on the request and one reply in a thread; mona's are not theirs to edit.
    expect(await screen.findAllByRole("button", { name: "Edit comment" })).toHaveLength(2);
    const own = screen.getByText(FIRST_COMMENT).closest("article")!;
    fireEvent.click(within(own as HTMLElement).getByRole("button", { name: "Edit comment" }));
    const editor = screen.getByRole("textbox", { name: "Edit comment" });
    fireEvent.change(editor, { target: { value: "Edited." } });
    fireEvent.keyDown(editor, { key: "Enter", metaKey: true });
    await waitFor(() => expect(client.editComment).toHaveBeenCalledWith(REF.url, expect.objectContaining({ id: "IC_1", kind: "comment" }), "Edited."));

    fireEvent.click(screen.getByRole("button", { name: "Remove the label enhancement" }));
    await waitFor(() => expect(client.labels).toHaveBeenCalledWith(REF.url, { remove: ["enhancement"] }));
    fireEvent.click(screen.getByRole("button", { name: "Request a review" }));
    fireEvent.click(await screen.findByRole("option", { name: "lisa" }));
    await waitFor(() => expect(client.reviewers).toHaveBeenCalledWith(REF.url, { add: ["lisa"] }));
  });
});

describe("merging, auto-merge, revert and stacks from the view", () => {
  const detail = () => parseGitHubDetail(REF, fixture("gh-pr-view-discussed.json"));
  const passing = (): PullRequestDetail => ({ ...detail(), checks: detail().checks.map((check) => ({ ...check, status: "passed" as const })) });

  it("offers auto-merge while a check fails, and shows the armed merge afterwards", async () => {
    const armed = { ...detail(), autoMerge: { method: "squash" as const } };
    const client = fakeClient({ action: vi.fn(async () => ({ detail: armed })) });
    const { workbench } = renderView(client);
    fireEvent.click(await screen.findByRole("button", { name: /Auto-merge \(squash and merge\)/u }));
    expect(screen.getByRole("heading", { name: "Enable auto-merge?" })).toBeTruthy();
    // GitHub deletes the branch of an automatic merge by the repository's own setting.
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Enable auto-merge" }));
    await waitFor(() => expect(client.action).toHaveBeenCalledWith(REF.url, { action: "auto-merge", method: "squash", threadId: "thread-1" }));
    expect(await screen.findByRole("img", { name: "Auto-merge (squash and merge)" })).toBeTruthy();
    expect(workbench.notify).toHaveBeenCalledWith(expect.stringContaining("Auto-merge turned on for PR #7"));
  });

  it("merges with the chosen method and deletes the branch when ticked", async () => {
    const merged: PullRequestDetail = { ...passing(), state: "merged" };
    const client = fakeClient({ view: vi.fn(async () => passing()), checks: vi.fn(async () => passing().checks), action: vi.fn(async () => ({ detail: merged, merge: { branchDeleted: "feat/output" } })) });
    const { workbench } = renderView(client);
    fireEvent.click(await screen.findByRole("button", { name: /^Squash and merge$/u }));
    expect(screen.getByRole("heading", { name: "Merge PR #7?" })).toBeTruthy();
    expect(client.action).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "Rebase and merge" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Delete feat\/output after merging/u }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Merge PR #7?" })).getByRole("button", { name: "Rebase and merge" }));
    await waitFor(() => expect(client.action).toHaveBeenCalledWith(REF.url, { action: "merge", method: "rebase", deleteBranch: true, threadId: "thread-1" }));
    await waitFor(() => expect(workbench.notify).toHaveBeenCalledWith("PR #7 merged. Deleted feat/output."));
  });

  it("names a long branch on a line of its own under the delete option, the full name in its tooltip", async () => {
    const dependabot = parseGitHubDetail(REF, fixture("gh-pr-view-dependabot.json"));
    const ready: PullRequestDetail = { ...dependabot, checks: dependabot.checks.map((check) => ({ ...check, status: "passed" as const })) };
    renderView(fakeClient({ view: vi.fn(async () => ready), checks: vi.fn(async () => ready.checks) }));
    fireEvent.click(await screen.findByRole("button", { name: /^Squash and merge$/u }));
    const dialog = screen.getByRole("dialog", { name: /^Merge PR #\d+\?$/u });
    const option = dialog.querySelector(".pr-merge-option")!;
    const branch = "dependabot/composer/static/backend/php-runtime-3063496fe1";
    expect(within(dialog).getByRole("checkbox", { name: `Delete ${branch} after merging` })).toBeTruthy();
    expect(option.querySelector(":scope > span")!.firstChild!.textContent).toBe("Delete the branch after merging");
    const name = option.querySelector<HTMLElement>(".pr-merge-branch")!;
    expect(name.textContent).toBe(branch);
    expect(name.style.whiteSpace).toBe("nowrap");
    expect(name.getAttribute("data-tooltip")).toBe(branch);
    expect(option.querySelector("code")).toBeNull();
  });

  it("reverts a merged request and opens the revert as its own tab", async () => {
    const merged: PullRequestDetail = { ...passing(), state: "merged" };
    const client = fakeClient({ view: vi.fn(async () => merged), action: vi.fn(async () => ({ detail: merged, created: "https://github.com/acme/tau/pull/8" })) });
    const { workbench } = renderView(client);
    fireEvent.click(await screen.findByRole("button", { name: "More pull request actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Revert changes/u }));
    fireEvent.click(screen.getByRole("button", { name: "Create revert PR" }));
    await waitFor(() => expect(client.action).toHaveBeenCalledWith(REF.url, { action: "revert", threadId: "thread-1" }));
    await waitFor(() => expect(workbench.openStageTab).toHaveBeenCalledWith("review.pull-request", expect.objectContaining({ url: "https://github.com/acme/tau/pull/8", number: 8 }), { key: "https://github.com/acme/tau/pull/8" }));
  });

  it("links the request to a thread picked by search, and lists the threads that link it", async () => {
    const client = fakeClient({ linkedThreads: vi.fn(async () => ["thread-2"]) });
    const { workbench } = renderView(client);
    fireEvent.click(await screen.findByRole("button", { name: "Linked from 1 thread" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Review the terminal/u }));
    expect(workbench.switchSession).toHaveBeenCalledWith("/sessions/two.jsonl");

    fireEvent.click(screen.getByRole("button", { name: "More pull request actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Link to thread/u }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search threads or projects" }), { target: { value: "ship" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.click(screen.getByRole("option", { name: /Ship the output helper/u }));
    await waitFor(() => expect(client.link).toHaveBeenCalledWith("thread-1", REF.url, "/project"));
  });

  it("shows the request's layer of its stack and merges the layers below it after asking", async () => {
    const stack: PullRequestStack = {
      number: 9, base: "main",
      layers: [
        { number: 6, url: "https://github.com/acme/tau/pull/6", headRef: "feat/base", headSha: "a", state: "open", title: "Base" },
        { number: 7, url: REF.url, headRef: "feat/output", headSha: "b", state: "open", title: "Add the output helper" },
        { number: 8, url: "https://github.com/acme/tau/pull/8", headRef: "feat/top", headSha: "c", state: "open", draft: true },
      ],
    };
    const client = fakeClient({ stack: vi.fn(async () => stack), stackAction: vi.fn(async () => detail()) });
    const { workbench } = renderView(client);
    fireEvent.click(await screen.findByRole("button", { name: "Stack #9, layer 2 of 3" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Base/u }));
    expect(workbench.openStageTab).toHaveBeenCalledWith("review.pull-request", expect.objectContaining({ number: 6 }), { key: "https://github.com/acme/tau/pull/6" });

    fireEvent.click(screen.getByRole("button", { name: "Stack #9, layer 2 of 3" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Merge stack \(2\)/u }));
    expect(screen.getByRole("heading", { name: "Merge 2 pull requests?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Merge stack" }));
    await waitFor(() => expect(client.stackAction).toHaveBeenCalledWith(REF.url, { action: "merge", seen: stack, method: "squash" }));
  });
});

describe("the pull-request view's Guide tab", () => {
  afterEach(() => guideProgress.clear());
  const switchOn = (shared: { preferences: PreferencesStore }) => act(() => shared.preferences.setOption(REVIEW_HOST_EXTENSION_ID, GUIDE_ENABLED_OPTION, true));

  it("is offered only when the beta switch is on", async () => {
    const { shared } = renderView(fakeClient({ guides: fakeGuideClient({ guide: sampleGuide() }) }));
    await screen.findByRole("heading", { name: "Add the output helper" });
    expect(screen.queryByRole("tab", { name: "Guide" })).toBeNull();
    switchOn(shared);
    expect(await screen.findByRole("tab", { name: "Guide" })).toBeTruthy();
  });

  it("is not offered by a provider that cannot write one, or by a client without guides", async () => {
    const { shared } = renderView(fakeClient({ guides: fakeGuideClient() }), undefined, false, { ...PARAMS, service: "azure-devops" });
    await screen.findByRole("heading", { name: "Add the output helper" });
    switchOn(shared);
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Summary", "Timeline"]);
    cleanup();
    const second = renderView(fakeClient());
    await screen.findByRole("heading", { name: "Add the output helper" });
    switchOn(second.shared);
    expect(screen.queryByRole("tab", { name: "Guide" })).toBeNull();
  });

  it.each(["gitlab", "forgejo", "bitbucket"] as const)("offers the Guide tab for %s when enabled", async (service) => {
    const { shared } = renderView(fakeClient({ guides: fakeGuideClient() }), undefined, false, { ...PARAMS, service });
    await screen.findByRole("heading", { name: "Add the output helper" });
    switchOn(shared);
    fireEvent.click(await screen.findByRole("tab", { name: "Guide" }));
    expect(await screen.findByText("No review guide yet")).toBeTruthy();
  });

  it("opens the empty state, reads the files for the excerpts only once there is a guide", async () => {
    const guides = fakeGuideClient();
    const { shared, client } = renderView(fakeClient({ guides }));
    switchOn(shared);
    fireEvent.click(await screen.findByRole("tab", { name: "Guide" }));
    expect(await screen.findByText("No review guide yet")).toBeTruthy();
    expect(client.files).not.toHaveBeenCalled();
    act(() => guides.publish({ guide: sampleGuide() }));
    expect(await screen.findByRole("heading", { name: "The output helper" })).toBeTruthy();
    await waitFor(() => expect(client.files).toHaveBeenCalled());
  });

  it("holds an excerpt's line comment for the review and Finish review opens the composer with it", async () => {
    const { shared } = renderView(fakeClient({ guides: fakeGuideClient({ guide: sampleGuide() }) }));
    switchOn(shared);
    fireEvent.click(await screen.findByRole("tab", { name: "Guide" }));
    fireEvent.click(await screen.findByRole("button", { name: "Comment on line 11" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Comment on line 11" }), { target: { value: "Count bytes." } });
    fireEvent.click(screen.getByRole("button", { name: "Add to review" }));
    expect(await screen.findByLabelText("Pending comment on line 11")).toBeTruthy();
    expect(shared.pending.comments(REF.url)).toEqual([expect.objectContaining({ path: "kits/terminal/output.ts", line: 11, side: "new", body: "Count bytes." })]);

    fireEvent.click(screen.getByRole("button", { name: "Next: The docs" }));
    fireEvent.click(await screen.findByRole("button", { name: "Next: The engine" }));
    fireEvent.click(await screen.findByRole("button", { name: "Finish review" }));
    const composer = await screen.findByRole("dialog", { name: "Review the pull request" });
    expect(within(composer).getByRole("list", { name: "Line comments in this review" }).textContent).toContain("Count bytes.");
  });

  it("opens a stop's file in the Code tab, and the tab asked for with focus opens first", async () => {
    const { shared } = renderView(fakeClient({ guides: fakeGuideClient({ guide: sampleGuide() }) }), undefined, false, { ...PARAMS, focus: "guide", at: 1 });
    switchOn(shared);
    fireEvent.click(await screen.findByRole("button", { name: "Open kits/package.json in Code" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "Code" }).getAttribute("aria-selected")).toBe("true"));
  });

  it("reveals a filtered test file explicitly opened from a guide", async () => {
    const storage = createMemoryStorage();
    storage.set("tau.review.hide-test-files", "true");
    setClientStorage(storage);
    try {
      const guide = sampleGuide({ stops: [{ title: "Regression", summary: "Read the regression.", attention: null, excerpts: [], files: [{ path: "src/a.test.ts" }], notes: [], questions: [] }] });
      const { shared } = renderView(fakeClient({ files: vi.fn(async () => interactionFiles()), guides: fakeGuideClient({ guide }) }), undefined, false, { ...PARAMS, focus: "guide", at: 1 });
      switchOn(shared);
      fireEvent.click(await screen.findByRole("button", { name: "Open src/a.test.ts in Code" }));
      await waitFor(() => expect(document.querySelector(".pr-file-header strong")?.textContent).toBe("a.test.ts"));
      expect((screen.getByRole("checkbox", { name: "Hide test files" }) as HTMLInputElement).checked).toBe(false);
      expect(storage.get("tau.review.hide-test-files")).toBe("false");
    } finally { setClientStorage(undefined); }
  });
});


describe("saved request display", () => {
  it("shows saved details and diffs offline, disables writes, and refreshes after reconnect", async () => {
    const storage = memoryStorage();
    const cache = new PullRequestCache(storage);
    const detail = await fakeClient().view(REF.url);
    const files = await fakeClient().files(REF.url);
    const invoke = vi.fn(async (command: string) => {
      if (command === "pr-view") return detail;
      if (command === "pr-files") return files;
      if (command === "pr-stack") return null;
      if (command === "pr-pipeline") return {};
      return [];
    });
    const client = pullRequestClient({ invoke, onEvent: () => () => undefined }, cache);
    await client.view(REF.url);
    await client.files(REF.url);
    cache.setConnected(false);
    invoke.mockClear();
    renderView(client);
    await screen.findByRole("heading", { name: detail.title });
    expect((await screen.findByText(/As of/)).textContent).toContain(OFFLINE_REASON);
    const merge = await screen.findByRole("button", { name: /Auto-merge \(squash and merge\)/u });
    expect((merge as HTMLButtonElement).disabled).toBe(true);
    expect(merge.getAttribute("data-tooltip")).toBe(OFFLINE_REASON);
    fireEvent.click(screen.getByRole("tab", { name: /Code/ }));
    fireEvent.click(await screen.findByRole("button", { name: /output\.ts/u }));
    await waitFor(() => expect(document.querySelectorAll(".diff-row").length).toBeGreaterThan(0));
    expect(invoke).not.toHaveBeenCalled();
    invoke.mockImplementation(async (command: string) => command === "pr-view" ? { ...detail, title: "Refreshed request" } : command === "pr-files" ? files : command === "pr-pipeline" ? {} : command === "pr-stack" ? null : []);
    act(() => cache.setConnected(true));
    await screen.findByRole("heading", { name: "Refreshed request" });
    await waitFor(() => expect((merge as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(OFFLINE_REASON)).toBeNull();
  });

  it("draws a saved detail while the live RPC is still pending", async () => {
    const cache = new PullRequestCache(memoryStorage());
    const detail = await fakeClient().view(REF.url);
    const transport = { invoke: vi.fn(async () => detail), onEvent: () => () => undefined };
    await pullRequestClient(transport, cache).view(REF.url);
    transport.invoke.mockImplementation(() => new Promise(() => undefined));
    renderView(pullRequestClient(transport, cache));
    await screen.findByRole("heading", { name: detail.title });
    expect((await screen.findByText(/As of/)).textContent).toContain("Saved on this device");
  });
});


it("disables a merge confirmation that was opened before the machine disconnected", async () => {
  const cache = new PullRequestCache(memoryStorage());
  renderView(fakeClient({ cache }));
  fireEvent.click(await screen.findByRole("button", { name: /Auto-merge \(squash and merge\)/u }));
  const dialog = await screen.findByRole("dialog", { name: "Enable auto-merge?" });
  const confirm = within(dialog).getByRole("button", { name: "Enable auto-merge" }) as HTMLButtonElement;
  await waitFor(() => expect(confirm.disabled).toBe(false));
  act(() => cache.setConnected(false));
  await within(dialog).findByText(OFFLINE_REASON);
  expect(confirm.disabled).toBe(true);
});

describe("explicit remote branch deletion from the request view", () => {
  const seen = { repository: "fork/tau-fork", branch: "feat/output", sha: "a".repeat(40) };
  const closed = (): PullRequestDetail => ({ ...parseGitHubDetail(REF, fixture("gh-pr-view-discussed.json")), state: "closed", headRepository: seen.repository, headRef: seen.branch, headSha: seen.sha });
  const openMenu = async () => fireEvent.click(await screen.findByRole("button", { name: "More pull request actions" }));
  it.each(["closed", "merged"] as const)("confirms the exact remote identity for a %s request and hides the completed action", async (state) => {
    const detail = { ...closed(), state };
    const client = fakeClient({ view: vi.fn(async () => detail), action: vi.fn(async () => ({ detail, branch: { branchDeleted: seen.branch } })) });
    const { workbench } = renderView(client);
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete branch…" }));
    const dialog = screen.getByRole("dialog", { name: "Delete remote branch?" });
    expect(dialog.textContent).toContain(`${seen.repository}:${seen.branch}`);
    expect(dialog.textContent).toContain(seen.sha);
    expect(client.action).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete branch" }));
    await waitFor(() => expect(client.action).toHaveBeenCalledWith(REF.url, { action: "delete-branch", seen }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(workbench.notify).toHaveBeenCalledWith(`Deleted ${seen.repository}:${seen.branch}.`);
    await openMenu();
    expect(screen.queryByRole("menuitem", { name: "Delete branch…" })).toBeNull();
  });
  it("cancels without a write, and keeps a refused deletion open for retry", async () => {
    const detail = closed();
    const action = vi.fn<PullRequestClient["action"]>().mockResolvedValueOnce({ detail, branch: { branchKept: "The remote branch moved." } }).mockResolvedValueOnce({ detail, branch: { branchDeleted: seen.branch } });
    renderView(fakeClient({ view: vi.fn(async () => detail), action }));
    await openMenu(); fireEvent.click(screen.getByRole("menuitem", { name: "Delete branch…" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(action).not.toHaveBeenCalled();
    await openMenu(); fireEvent.click(screen.getByRole("menuitem", { name: "Delete branch…" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete branch" }));
    expect((await screen.findByRole("alert")).textContent).toContain("The remote branch moved.");
    fireEvent.click(screen.getByRole("button", { name: "Delete branch" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(action).toHaveBeenCalledTimes(2);
  });
  it("disables deletion on a read-only device", async () => {
    const client = fakeClient({ view: vi.fn(async () => closed()) });
    renderView(client, undefined, true);
    await openMenu();
    expect((screen.getByRole("menuitem", { name: /^Delete branch/u }) as HTMLButtonElement).disabled).toBe(true);
    expect(client.action).not.toHaveBeenCalled();
  });
  it("disables an already open deletion confirmation after going offline", async () => {
    const cache = new PullRequestCache(memoryStorage());
    const client = fakeClient({ cache, view: vi.fn(async () => closed()) });
    renderView(client);
    await openMenu(); fireEvent.click(screen.getByRole("menuitem", { name: "Delete branch…" }));
    act(() => cache.setConnected(false));
    const button = screen.getByRole("button", { name: "Delete branch" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(client.action).not.toHaveBeenCalled();
  });
  it.each(["open", "missing"])("omits deletion for an open request or missing head identity: %s", async (kind) => {
    const detail = { ...closed(), ...(kind === "open" ? { state: "open" as const } : { headRepository: undefined }) };
    renderView(fakeClient({ view: vi.fn(async () => detail) }));
    await openMenu();
    expect(screen.queryByRole("menuitem", { name: "Delete branch…" })).toBeNull();
  });
});

describe("request code file controls", () => {
  afterEach(() => setClientStorage(undefined));

  async function openCode(client: PullRequestClient) {
    renderView(client);
    await screen.findByRole("heading", { name: "Add the output helper" });
    fireEvent.click(screen.getByRole("tab", { name: "Code" }));
    await screen.findByRole("button", { name: /a\.test\.ts/u });
  }

  it("filters the selected test, navigation and open search together, and persists the toggle", async () => {
    const storage = createMemoryStorage();
    setClientStorage(storage);
    const client = fakeClient({ files: vi.fn(async () => interactionFiles()), threads: vi.fn(async () => []) });
    await openCode(client);
    fireEvent.click(screen.getByRole("button", { name: /a\.test\.ts/u }));
    fireEvent.keyDown(document.querySelector(".pr-code")!, { key: "f", metaKey: true });
    fireEvent.change(await screen.findByRole("textbox", { name: "Find in diff" }), { target: { value: "testOnlyNeedle" } });
    await screen.findByText("1 of 1");
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide test files" }));
    expect(screen.queryByRole("button", { name: /a\.test\.ts/u })).toBeNull();
    expect(document.querySelector(".pr-file-header strong")?.textContent).toBe("a.ts");
    expect(screen.getByText("3 of 4 files")).toBeTruthy();
    await screen.findByText("No results");
    fireEvent.click(screen.getByRole("button", { name: "Next file" }));
    expect(document.querySelector(".pr-file-header strong")?.textContent).toBe("c.ts");
    fireEvent.click(screen.getByRole("button", { name: "Previous file" }));
    expect(document.querySelector(".pr-file-header strong")?.textContent).toBe("a.ts");
    expect(client.viewed).not.toHaveBeenCalled();
    cleanup();
    renderView(client);
    await screen.findByRole("heading", { name: "Add the output helper" });
    fireEvent.click(screen.getByRole("tab", { name: "Code" }));
    expect((await screen.findByRole("checkbox", { name: "Hide test files" }) as HTMLInputElement).checked).toBe(true);
    await screen.findByRole("button", { name: /^.*a\.ts/u });
    expect(screen.queryByRole("button", { name: /a\.test\.ts/u })).toBeNull();
  });

  it("marks and unmarks visible ranges without advancing for each item or marking the hidden test", async () => {
    const client = fakeClient({ files: vi.fn(async () => interactionFiles()), threads: vi.fn(async () => []) });
    await openCode(client);
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide test files" }));
    await act(async () => { fireEvent.click(screen.getByRole("checkbox", { name: "Viewed" })); });
    expect(document.querySelector(".pr-file-header strong")?.textContent).toBe("c.ts");
    fireEvent.click(screen.getByRole("button", { name: /d\.ts/u }));
    await act(async () => { fireEvent.click(screen.getByRole("checkbox", { name: "Viewed" }), { shiftKey: true }); });
    expect(client.viewed).toHaveBeenCalledTimes(3);
    for (const path of ["src/a.ts", "src/c.ts", "src/d.ts"]) expect(client.viewed).toHaveBeenCalledWith(REF.url, path, true);
    expect(document.querySelector(".pr-file-header strong")?.textContent).toBe("d.ts");
    expect(screen.getByText("3 / 4 viewed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /a\.ts/u }));
    await act(async () => { fireEvent.click(screen.getByRole("checkbox", { name: "Viewed" }), { shiftKey: true }); });
    for (const path of ["src/a.ts", "src/c.ts", "src/d.ts"]) expect(client.viewed).toHaveBeenCalledWith(REF.url, path, false);
    expect(screen.getByText("0 / 4 viewed")).toBeTruthy();
    expect(client.viewed).not.toHaveBeenCalledWith(REF.url, "src/a.test.ts", expect.anything());
  });

  it("keeps the filter available when all changed files are tests", async () => {
    const files = interactionFiles();
    files.files = files.files.filter((file) => file.path === "src/a.test.ts");
    files.diffs = files.diffs.filter((diff) => diff.path === "src/a.test.ts");
    const client = fakeClient({ files: vi.fn(async () => files), threads: vi.fn(async () => []) });
    await openCode(client);
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide test files" }));
    expect(screen.getByText("0 of 1 file")).toBeTruthy();
    expect(screen.getByText("All changed files are hidden by the test file filter.")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Viewed" })).toBeNull();
    expect(client.viewed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide test files" }));
    expect(screen.getByRole("button", { name: /a\.test\.ts/u })).toBeTruthy();
  });

});

describe("provider policy in the stage PR view", () => {
  it("groups required checks without allowing an optional failure into the rollup", async () => {
    const checks = [{ name: "build", status: "passed" as const, required: true }, { name: "lint", status: "failed" as const, required: false }, { name: "deploy", status: "pending" as const, required: true, expected: true, description: 'Waiting for "deploy" to report' }];
    const detail = { ...parseGitHubDetail(REF, fixture("gh-pr-view-discussed.json")), checks };
    renderView(fakeClient({ view: vi.fn(async () => detail), checks: vi.fn(async () => checks) }), undefined, false, { ...PARAMS, focus: "checks", at: 1 });
    const required = await screen.findByRole("heading", { name: "Required" });
    expect(required).toBeTruthy();
    expect(await screen.findByText('Waiting for "deploy" to report')).toBeTruthy();
    expect(screen.getByText("Not required")).toBeTruthy();
    expect(screen.getAllByText("1 of 2 required checks passed").length).toBeGreaterThan(0);
  });

  it("saves explicit maintainer access in the open menu, with optimistic state and rollback", async () => {
    const detail = { ...parseGitHubDetail(REF, fixture("gh-pr-view-discussed.json")), headRepository: "octo/tau", maintainerCanModify: true, viewerCanUpdate: true, viewerCanAllowMaintainerEdits: true };
    let reject!: (reason: Error) => void;
    const update = vi.fn(() => new Promise<PullRequestDetail>((_resolve, no) => { reject = no; }));
    const { workbench } = renderView(fakeClient({ view: vi.fn(async () => detail), update }));
    fireEvent.click(await screen.findByRole("button", { name: "More pull request actions" }));
    const toggle = await screen.findByRole("menuitemcheckbox", { name: /Allow edits from maintainers/ });
    expect(screen.getByRole("menuitemcheckbox", { name: /Allow edits from maintainers/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByRole("menuitemcheckbox", { name: /Allow edits from maintainers/ }).getAttribute("aria-checked")).toBe("false"));
    expect(screen.getByText("Saving…")).toBeTruthy();
    expect(update).toHaveBeenCalledWith(REF.url, { maintainerCanModify: false, expectedMaintainerCanModify: true });
    await act(async () => reject(new Error("permission revoked")));
    await waitFor(() => expect(screen.getByRole("menuitemcheckbox", { name: /Allow edits from maintainers/ }).getAttribute("aria-checked")).toBe("true"));
    expect(workbench.notify).toHaveBeenCalledWith("Couldn't save maintainer access. permission revoked", "error");
  });

  it("keeps an eligible maintainer toggle disabled on a read-only device", async () => {
    const detail = { ...parseGitHubDetail(REF, fixture("gh-pr-view-discussed.json")), headRepository: "octo/tau", maintainerCanModify: true, viewerCanUpdate: true, viewerCanAllowMaintainerEdits: true };
    const client = fakeClient({ view: vi.fn(async () => detail) });
    renderView(client, undefined, true);
    fireEvent.click(await screen.findByRole("button", { name: "More pull request actions" }));
    const toggle = await screen.findByRole("menuitemcheckbox", { name: /Allow edits from maintainers/ });
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(toggle);
    expect(client.update).not.toHaveBeenCalled();
  });
});
