import type { HostSnapshot, ThreadIndexSnapshot, UiProject, UiSession } from "../shared/contracts";
import type { DraftThread } from "./draft-threads";

export interface ThreadActivitySnapshot {
  activeThreadId: string;
  isStreaming: boolean;
  runningToolName?: string;
  unreadThreadIds: readonly string[];
  waitingThreadIds: readonly string[];
  /** When each waiting thread was first asked, where the host said; absent for one it did not time. */
  waitingSince?: Readonly<Record<string, number>>;
  /** Threads with a run in flight, whether or not they are the one on screen. */
  runningThreadIds: readonly string[];
  /** Threads whose last delivery the host refused or whose last turn failed; cleared when one starts again. */
  failedThreadIds: readonly string[];
  /** Threads a restart cut a turn short in, as the index reports them. */
  interruptedThreadIds: readonly string[];
  /** Threads a provider's usage or rate limit stopped, as the index reports them. */
  limitedThreadIds: readonly string[];
  /** When each run started, keyed by Tau thread id: the host's time where it said, else this client's. */
  runningStartedAt: Readonly<Record<string, number>>;
}

export interface ThreadStoreSnapshot {
  /** False while the host is still enumerating persisted threads. */
  complete?: boolean;
  unavailableBackends?: readonly string[];
  projects: readonly UiProject[];
  threads: readonly UiSession[];
  activeThreadId: string;
  /** Derived: the active thread has a run in flight. Never assigned directly. */
  isStreaming: boolean;
  runningToolName?: string;
  /** Threads whose last run finished without the user watching. Cleared on open. */
  unreadThreadIds: readonly string[];
  /** Threads stalled on an extension question; they cannot continue until answered. */
  waitingThreadIds: readonly string[];
  /** When each waiting thread was first asked, where the host said; absent for one it did not time. */
  waitingSince?: Readonly<Record<string, number>>;
  /** Threads with a run in flight, whether or not they are the one on screen. */
  runningThreadIds: readonly string[];
  /** Derived: refused deliveries, then the threads the index says failed their last turn. */
  failedThreadIds: readonly string[];
  /** Threads a restart cut a turn short in, as the index reports them. */
  interruptedThreadIds: readonly string[];
  /** Threads a provider's usage or rate limit stopped, as the index reports them. */
  limitedThreadIds: readonly string[];
  /** Local start times for live sidebar timers, keyed by Tau thread id. */
  runningStartedAt: Readonly<Record<string, number>>;
}

export const EMPTY_SNAPSHOT: ThreadStoreSnapshot = {
  projects: [],
  threads: [],
  activeThreadId: "",
  isStreaming: false,
  unreadThreadIds: [],
  waitingThreadIds: [],
  runningThreadIds: [],
  failedThreadIds: [],
  interruptedThreadIds: [],
  limitedThreadIds: [],
  runningStartedAt: {},
};

const ACTIVITY_KEYS = [
  "activeThreadId", "isStreaming", "runningToolName", "unreadThreadIds", "waitingThreadIds", "waitingSince",
  "runningThreadIds", "failedThreadIds", "interruptedThreadIds", "limitedThreadIds", "runningStartedAt",
] as const satisfies ReadonlyArray<keyof ThreadActivitySnapshot>;

function activityOf(snapshot: ThreadStoreSnapshot): ThreadActivitySnapshot {
  return Object.fromEntries(ACTIVITY_KEYS.map((key) => [key, snapshot[key]])) as unknown as ThreadActivitySnapshot;
}

function threadEqual(left: UiSession, right: UiSession): boolean {
  return left === right || left.id === right.id &&
    left.path === right.path &&
    left.title === right.title &&
    left.modifiedAt === right.modifiedAt &&
    left.createdAt === right.createdAt &&
    left.parentThreadId === right.parentThreadId &&
    left.projectless === right.projectless &&
    same(left.origin, right.origin) &&
    left.projectPath === right.projectPath &&
    left.workspaceId === right.workspaceId &&
    left.projectDisplayPath === right.projectDisplayPath &&
    left.projectName === right.projectName &&
    left.projectLabel === right.projectLabel &&
    left.messageCount === right.messageCount &&
    left.backendKind === right.backendKind &&
    same(left.machine, right.machine) &&
    left.interrupted === right.interrupted &&
    left.turnError === right.turnError &&
    left.runtimeError === right.runtimeError &&
    left.modelProvider === right.modelProvider &&
    left.model === right.model &&
    left.queueHeld === right.queueHeld &&
    same(left.limit, right.limit) &&
    same(left.queued, right.queued) &&
    same(left.usage, right.usage) &&
    same(left.goal, right.goal) &&
    same(left.background, right.background) &&
    same(left.mcpClient, right.mcpClient);
}

/** Small host-owned records, a fresh object each publication: compared field by field, never as JSON. */
function same(left: unknown, right: unknown): boolean {
  if (left === right || !left || !right || typeof left != "object") return left === right;
  let keys = 0;
  for (const key in left) if (keys++, !same((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key])) return false;
  for (const _ in right) keys--;
  return !keys;
}

function preserveObservedModelProvider(incoming: UiSession, existing: UiSession | undefined): UiSession {
  return incoming.modelProvider === undefined && existing?.modelProvider !== undefined
    ? { ...incoming, modelProvider: existing.modelProvider, ...(existing.model !== undefined ? { model: existing.model } : {}) }
    : incoming;
}

/** Keeps the previous array when the ids are the same, so a rescan is not a change. */
function sameIds(previous: readonly string[], next: readonly string[]): readonly string[] {
  return next === previous || next.length === previous.length && next.every((id, index) => id === previous[index]) ? previous : next;
}

function stabilizeProjects(
  previous: readonly UiProject[],
  incoming: readonly UiProject[],
): readonly UiProject[] {
  if (previous === incoming) return previous;
  const previousByPath = new Map(previous.map((project) => [project.path, project] as const));
  const next = incoming.map((project) => {
    const old = previousByPath.get(project.path);
    return old && same(old, project) ? old : project;
  });
  return next.length === previous.length && next.every((project, index) => project === previous[index]) ? previous : next;
}

/** Reconnects usually repeat the same ordered rows. Allocate only after the first difference. */
function stabilizeThreads(
  previous: readonly UiSession[],
  positions: ReadonlyMap<string, number>,
  incoming: readonly UiSession[],
): readonly UiSession[] {
  if (previous === incoming) return previous;
  let next: UiSession[] | undefined = previous.length === incoming.length ? undefined : [];
  for (let i = 0; i < incoming.length; i++) {
    const row = incoming[i]!;
    const index = previous[i]?.id === row.id ? i : positions.get(row.id);
    const old = index === undefined ? undefined : previous[index];
    const thread = preserveObservedModelProvider(preserveNonemptyThread(row, old), old);
    const kept = old && threadEqual(old, thread) ? old : thread;
    if (!next && kept !== previous[i]) next = previous.slice(0, i);
    next?.push(kept);
  }
  return next ?? previous;
}

/** A delayed shell must not hide a thread whose first prompt was already observed. */
function preserveNonemptyThread(shell: UiSession, existing?: UiSession): UiSession {
  return shell.messageCount === 0 && (existing?.messageCount ?? 0) > 0
    ? { ...shell, messageCount: existing!.messageCount }
    : shell;
}

export class ThreadStore {
  /** Live lifecycle events and bootstrap runs outrank delayed transcript details. */
  private readonly observedRunIds = new Set<string>();
  private snapshot: ThreadStoreSnapshot = EMPTY_SNAPSHOT;
  private threadIds: readonly string[] = [];
  /** Rebuilt only on insert, removal or reorder. A shell update keeps its position. */
  private positions = new Map<string, number>();
  private turnErrors: readonly string[] = [];
  private listeners = new Set<() => void>();
  private idListeners = new Set<() => void>();
  private projectListeners = new Set<() => void>();
  private activityListeners = new Set<() => void>();
  private activitySnapshot = activityOf(EMPTY_SNAPSHOT);
  private shellListeners = new Map<string, Set<() => void>>();
  private runningTools = new Map<string, string>();
  /** Deliveries the host refused, by thread; the rest of `failedThreadIds` comes from the index. */
  private refusedThreadIds: readonly string[] = [];
  private drafts: readonly DraftThread[] = [];
  private draftListeners = new Set<() => void>();

  getSnapshot = (): ThreadStoreSnapshot => this.snapshot;
  getThreadIds = (): readonly string[] => this.threadIds;
  getProjects = (): readonly UiProject[] => this.snapshot.projects;
  getActivity = (): ThreadActivitySnapshot => this.activitySnapshot;
  getThread = (id: string): UiSession | undefined => {
    const index = this.positions.get(id);
    return index === undefined ? undefined : this.snapshot.threads[index];
  };
  /** New threads' drafts, newest first: the one on screen and the ones left with text in them. */
  getDrafts = (): readonly DraftThread[] => this.drafts;

  subscribeToDrafts = (listener: () => void): (() => void) => {
    this.draftListeners.add(listener);
    return () => this.draftListeners.delete(listener);
  };

  setDrafts(drafts: readonly DraftThread[]): void {
    this.drafts = drafts;
    this.draftListeners.forEach((listener) => listener());
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  subscribeToProjects = (listener: () => void): (() => void) => {
    this.projectListeners.add(listener);
    return () => this.projectListeners.delete(listener);
  };

  subscribeToActivity = (listener: () => void): (() => void) => {
    this.activityListeners.add(listener);
    return () => this.activityListeners.delete(listener);
  };

  /** Subscribe only to navigation order; shell updates do not invalidate this listener. */
  subscribeToIds = (listener: () => void): (() => void) => {
    this.idListeners.add(listener);
    return () => this.idListeners.delete(listener);
  };

  /** Subscribe to one shell record, preserving row-level render isolation. */
  subscribeToThread = (id: string, listener: () => void): (() => void) => {
    let listeners = this.shellListeners.get(id);
    if (!listeners) { listeners = new Set(); this.shellListeners.set(id, listeners); }
    listeners.add(listener);
    return () => {
      listeners?.delete(listener);
      if (listeners?.size === 0) this.shellListeners.delete(id);
    };
  };

  applyHostSnapshot(snapshot: HostSnapshot): void {
    this.runningTools.clear();
    this.publish({ ...this.snapshot, activeThreadId: snapshot.sessionId, runningToolName: undefined });
    this.setThreadRunningHint(snapshot.sessionId, snapshot.isStreaming);
  }

  applyThreadIndex(threadIndex: ThreadIndexSnapshot): void {
    if (threadIndex.runs) {
      this.observedRunIds.clear();
      for (const thread of threadIndex.sessions) this.observedRunIds.add(thread.id);
      for (const id of Object.keys(threadIndex.runs)) this.observedRunIds.add(id);
    }
    this.publish({
      ...this.snapshot,
      complete: threadIndex.complete,
      unavailableBackends: sameIds(this.snapshot.unavailableBackends ?? [], threadIndex.unavailableBackends ?? []),
      projects: stabilizeProjects(this.snapshot.projects, threadIndex.projects),
      threads: stabilizeThreads(this.snapshot.threads, this.positions, threadIndex.sessions),
      ...(threadIndex.runs ? this.runsFromHost(threadIndex.runs) : {}),
    });
  }

  /** A bootstrap's runs replace this client's: it may have missed a start or an end while away. */
  private runsFromHost(runs: Readonly<Record<string, number>>): Pick<ThreadStoreSnapshot, "runningThreadIds" | "runningStartedAt"> {
    const ids = Object.keys(runs);
    const { runningThreadIds, runningStartedAt } = this.snapshot;
    const sameRuns = ids.length === runningThreadIds.length && runningThreadIds.every((id) => Object.hasOwn(runs, id));
    const sameStarts = sameRuns && ids.every((id) => runningStartedAt[id] === runs[id]);
    this.refusedThreadIds = this.refusedThreadIds.filter((id) => runs[id] === undefined);
    return {
      runningThreadIds: sameRuns ? runningThreadIds : ids,
      runningStartedAt: sameStarts && Object.keys(runningStartedAt).length === ids.length ? runningStartedAt : { ...runs },
    };
  }

  setThreadModelProvider(sessionId: string, modelProvider: string | undefined, model?: string): void {
    const shell = this.getThread(sessionId);
    if (!shell || (shell.modelProvider === modelProvider && (model ?? shell.model) === shell.model)) return;
    this.applyThreadShell(sessionId, { ...shell, modelProvider, ...(model ? { model } : {}) });
  }

  applyThreadShell(sessionId: string, shell?: UiSession, removed = false): void {
    const current = this.snapshot.threads;
    const existingIndex = this.positions.get(sessionId) ?? -1;
    let threads: readonly UiSession[] = current;
    if (removed) {
      this.observedRunIds.delete(sessionId);
      if (existingIndex >= 0) threads = current.filter((thread) => thread.id !== sessionId);
    } else if (shell) {
      const existing = current[existingIndex];
      // A shell read before the first prompt was written says 0; one the thread outgrew never takes it back.
      const counted = preserveNonemptyThread(shell, existing);
      const mergedShell = preserveObservedModelProvider(counted, existing);
      if (existingIndex < 0) threads = [mergedShell, ...current];
      else if (!threadEqual(current[existingIndex], mergedShell)) {
        const next = [...current];
        next[existingIndex] = mergedShell;
        threads = next;
      }
    }
    if (threads !== current) this.publish({ ...this.snapshot, threads });
  }

  /**
   * Run state belongs to the thread, not to whichever thread is on screen.
   * `startedAt` is the host's start of the run and wins over this client's clock.
   */
  setThreadRunning(threadId: string, running: boolean, startedAt?: number): void {
    if (!threadId) return;
    const finishedInBackground = !running && this.snapshot.runningThreadIds.includes(threadId)
      && this.snapshot.activeThreadId !== threadId;
    this.observedRunIds.add(threadId);
    this.updateThreadRunning(threadId, running, startedAt);
    if (finishedInBackground) this.markUnread(threadId);
  }

  /** A transcript or optimistic delivery can seed activity before any live report, never replace one. */
  setThreadRunningHint(threadId: string, running: boolean): void {
    if (!this.observedRunIds.has(threadId)) this.updateThreadRunning(threadId, running);
  }

  private updateThreadRunning(threadId: string, running: boolean, startedAt?: number): void {
    if (!threadId) return;
    const current = this.snapshot.runningThreadIds;
    const alreadyRunning = current.includes(threadId);
    const knownStart = this.snapshot.runningStartedAt[threadId];
    const hasStartedAt = knownStart !== undefined;
    if (running === alreadyRunning && running === hasStartedAt && (!running || startedAt === undefined || startedAt === knownStart)) return;
    const runningStartedAt = { ...this.snapshot.runningStartedAt };
    if (running) runningStartedAt[threadId] = startedAt ?? knownStart ?? Date.now();
    else delete runningStartedAt[threadId];
    // A thread that runs again is no longer the thread that failed.
    if (running) this.refusedThreadIds = this.refusedThreadIds.filter((id) => id !== threadId);
    // A run starts from a prompt: the list keeps a new thread when its run ends before the host's shell counts it.
    const threads = running && this.getThread(threadId)?.messageCount === 0
      ? this.snapshot.threads.map((thread) => thread.id === threadId ? { ...thread, messageCount: 1 } : thread)
      : this.snapshot.threads;
    this.publish({
      ...this.snapshot,
      threads,
      runningThreadIds: running ? (alreadyRunning ? current : [...current, threadId]) : current.filter((id) => id !== threadId),
      runningStartedAt,
    });
  }

  setActiveThread(activeThreadId: string, isStreaming?: boolean): void {
    // The tools that ran belong to the thread left.
    if (activeThreadId !== this.snapshot.activeThreadId) this.runningTools.clear();
    this.publish({ ...this.snapshot, activeThreadId, runningToolName: undefined });
    if (isStreaming !== undefined) this.setThreadRunningHint(activeThreadId, isStreaming);
  }

  toolStarted(id: string, name: string): void {
    this.runningTools.set(id, name);
    this.publish({ ...this.snapshot, runningToolName: name });
  }

  toolEnded(id: string): void {
    this.runningTools.delete(id);
    const runningToolName = [...this.runningTools.values()].at(-1);
    this.publish({ ...this.snapshot, runningToolName });
  }

  /** A delivery the host refused. The thread keeps saying so until it runs again. */
  markFailed(threadId: string): void {
    if (!threadId || this.refusedThreadIds.includes(threadId)) return;
    this.refusedThreadIds = [...this.refusedThreadIds, threadId];
    this.publish({ ...this.snapshot });
  }

  markUnread(threadId: string): void {
    if (!threadId || this.snapshot.unreadThreadIds.includes(threadId)) return;
    this.publish({ ...this.snapshot, unreadThreadIds: [...this.snapshot.unreadThreadIds, threadId] });
  }

  /** The threads above one, nearest first: its parent, that one's parent, and so on. */
  ancestorsOf(threadId: string): string[] {
    const above: string[] = [];
    const seen = new Set([threadId]);
    for (let id = this.getThread(threadId)?.parentThreadId; id && !seen.has(id); id = this.getThread(id)?.parentThreadId) {
      seen.add(id);
      above.push(id);
    }
    return above;
  }

  setWaiting(threadIds: readonly string[], since: Readonly<Record<string, number>> = {}): void {
    const next = [...new Set(threadIds)].sort();
    const current = [...this.snapshot.waitingThreadIds].sort();
    const known = this.snapshot.waitingSince ?? {};
    const sameSince = Object.keys(since).length === Object.keys(known).length && Object.keys(since).every((id) => known[id] === since[id]);
    if (sameSince && next.length === current.length && next.every((id, index) => id === current[index])) return;
    this.publish({ ...this.snapshot, waitingThreadIds: next, waitingSince: sameSince ? known : { ...since } });
  }

  /** Open questions wait on their thread and every thread above it, since the first of them was asked. */
  setAsking(prompts: readonly { sessionId: string; askedAt?: number }[]): void {
    const since: Record<string, number> = {};
    const ids = prompts.flatMap(({ sessionId, askedAt }) => {
      const waiting = [sessionId, ...this.ancestorsOf(sessionId)];
      if (askedAt !== undefined) for (const id of waiting) since[id] = Math.min(since[id] ?? askedAt, askedAt);
      return waiting;
    });
    this.setWaiting(ids, since);
  }

  markRead(threadId: string): void {
    if (!this.snapshot.unreadThreadIds.includes(threadId)) return;
    this.publish({
      ...this.snapshot,
      unreadThreadIds: this.snapshot.unreadThreadIds.filter((id) => id !== threadId),
    });
  }

  private publish(candidate: ThreadStoreSnapshot): void {
    // `isStreaming` is not stored: it is the run state of whichever thread is
    // on screen, so `setThreadRunning` stays its only writer.
    const isStreaming = Boolean(candidate.activeThreadId) && candidate.runningThreadIds.includes(candidate.activeThreadId);
    const previous = this.snapshot;
    const previousPositions = this.positions;
    const threadsChanged = previous.threads !== candidate.threads;
    let { interruptedThreadIds, limitedThreadIds } = previous;
    // Activity events, including every tool start and end, never scan the thread index.
    if (threadsChanged) {
      const interrupted: string[] = [];
      const limited: string[] = [];
      const failed: string[] = [];
      let reordered = candidate.threads.length !== this.threadIds.length;
      for (let i = 0; i < candidate.threads.length; i++) {
        const thread = candidate.threads[i]!;
        if (thread.interrupted) interrupted.push(thread.id);
        if (thread.limit) limited.push(thread.id);
        if (thread.turnError) failed.push(thread.id);
        if (thread.id !== this.threadIds[i]) reordered = true;
      }
      interruptedThreadIds = sameIds(previous.interruptedThreadIds, interrupted);
      limitedThreadIds = sameIds(previous.limitedThreadIds, limited);
      this.turnErrors = failed;
      if (reordered) {
        const positions = new Map<string, number>();
        this.threadIds = candidate.threads.map(({ id }, index) => { positions.set(id, index); return id; });
        this.positions = positions;
      }
    }
    const failedThreadIds = sameIds(previous.failedThreadIds, this.refusedThreadIds.length
      ? [...new Set([...this.refusedThreadIds, ...this.turnErrors])]
      : this.turnErrors);
    const next = { ...candidate, isStreaming, interruptedThreadIds, failedThreadIds, limitedThreadIds };
    const activityChanged = ACTIVITY_KEYS.some((key) => next[key] !== previous[key]);
    if (!activityChanged && next.complete === previous.complete && next.unavailableBackends === previous.unavailableBackends && next.projects === previous.projects && next.threads === previous.threads) return;
    this.snapshot = next;
    if (next.projects !== previous.projects) this.projectListeners.forEach((listener) => listener());
    if (activityChanged) {
      this.activitySnapshot = activityOf(next);
      this.activityListeners.forEach((listener) => listener());
    }
    if (previousPositions !== this.positions || next.complete !== previous.complete || next.unavailableBackends !== previous.unavailableBackends) {
      this.idListeners.forEach((listener) => listener());
    }
    if (threadsChanged) {
      // Only mounted rows have listeners. A removed row also needs to observe its absence.
      this.shellListeners.forEach((listeners, id) => {
        const index = previousPositions.get(id);
        const old = index === undefined ? undefined : previous.threads[index];
        if (old !== this.getThread(id)) listeners.forEach((listener) => listener());
      });
    }
    this.listeners.forEach((listener) => listener());
  }
}
