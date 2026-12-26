import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesktopTraySnapshot, DesktopTrayThread } from "@t3tools/contracts/ipc";
import { resolveThreadConnectionStatus, type EnvironmentThreadShell } from "./models.ts";
import { sameData } from "./sameData.ts";
import { hasUnseenRunFailure } from "./threadSettled.ts";

export type ThreadListStatus =
  | "connecting"
  | "reconnecting"
  | "offline"
  | "approval"
  | "input"
  | "action"
  | "request"
  | "preparing"
  | "working"
  | "waiting"
  | "failed"
  | "limited"
  | "ready";

export type ThreadListStatusInput = Pick<
  EnvironmentThreadShell,
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "runtime"
  | "blockedOnThreadWait"
  | "connectionPhase"
  | "remoteWorking"
> & {
  readonly pendingBackgroundTasks?: EnvironmentThreadShell["pendingBackgroundTasks"] | undefined;
  readonly source?: Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest"> | undefined;
};

export type ThreadUnseenCompletionInput = Pick<EnvironmentThreadShell, "latestRun"> & {
  readonly lastVisitedAt?: string | null | undefined;
  readonly source?:
    | Pick<EnvironmentThreadShell["source"], "latestRunQuiet" | "lastResultAt">
    | undefined;
};

export type ThreadListRowStatusInput = ThreadListStatusInput & ThreadUnseenCompletionInput;

export function hasUnseenCompletion(thread: ThreadUnseenCompletionInput): boolean {
  // A scheduled check that said nothing has no result to mark Done, but the one before it may.
  const completedAtMs =
    thread.source?.latestRunQuiet === true
      ? (thread.source.lastResultAt?.epochMilliseconds ?? NaN)
      : Date.parse(thread.latestRun?.completedAt ?? "");
  if (Number.isNaN(completedAtMs)) return false;
  if (thread.latestRun?.status === "interrupted" || thread.latestRun?.status === "cancelled") {
    return false;
  }
  if (!thread.lastVisitedAt) return false;
  const lastVisitedAtMs = Date.parse(thread.lastVisitedAt);
  if (Number.isNaN(lastVisitedAtMs)) return true;
  return completedAtMs > lastVisitedAtMs;
}

/** Input with no question to answer: the agent waits on work only the user can finish. */
export function waitsOnlyOnUserAction(
  thread: Pick<
    ThreadListStatusInput,
    "pendingSubagentRequest" | "source" | "pendingBackgroundTasks"
  >,
): boolean {
  return (
    thread.pendingSubagentRequest !== "user_input" &&
    thread.source?.pendingRuntimeRequest?.kind !== "user_input" &&
    (thread.pendingBackgroundTasks ?? []).some((task) => task.needsUserAction === true)
  );
}

export function resolveThreadRequest(thread: ThreadListStatusInput) {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
    return "approval";
  }
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
    return waitsOnlyOnUserAction(thread) ? "action" : "input";
  }
  // A guest is waiting on the owner; the agent's own requests come first.
  if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    return "request";
  }
  return null;
}

export function resolveThreadListStatus(thread: ThreadListStatusInput): ThreadListStatus {
  const request = resolveThreadRequest(thread);
  if (request) return request;
  const connectionStatus = resolveThreadConnectionStatus(thread);
  if (connectionStatus !== null) return connectionStatus;
  if (thread.runtime?.status === "running" && thread.blockedOnThreadWait === true) {
    return "waiting";
  }
  if (thread.runtime?.status === "preparing") {
    return "preparing";
  }
  if (
    thread.runtime !== null &&
    ["queued", "starting", "running", "waiting"].includes(thread.runtime.status)
  ) {
    return "working";
  }
  if (thread.runtime?.status === "idle") {
    return "waiting";
  }
  if (thread.remoteWorking) return "working";
  if (thread.runtime?.status === "failed") {
    return thread.runtime.lastErrorClass === "usage_limit" ? "limited" : "failed";
  }
  return "ready";
}

/** Row status: a failure the user has already opened settles to ready, like Done. */
export function resolveThreadListRowStatus(thread: ThreadListRowStatusInput): ThreadListStatus {
  const status = resolveThreadListStatus(thread);
  // A runtime failure without a failed run has nothing to date it, so it stays.
  if (status !== "failed" || thread.latestRun?.status !== "failed") return status;
  return hasUnseenRunFailure(thread) ? status : "ready";
}

/** Side-chat requests appear on their parent; a read failure no longer needs attention. */
function trayThreadStatus(
  thread: EnvironmentThreadShell,
  status: ThreadListStatus,
): DesktopTrayThread["status"] | null {
  switch (status) {
    case "approval":
    case "action":
    case "input":
    case "request":
      if (thread.lineage.sideChat) return null;
      return status === "approval" ? "approval" : "input";
    case "failed":
    case "limited":
      return thread.latestRun?.status === "failed" && !hasUnseenRunFailure(thread)
        ? null
        : "failed";
    case "working":
    case "preparing":
    case "waiting":
      return "running";
    default:
      return null;
  }
}

/** Reuse notification observations so the tray never needs a second shell subscription. */
export function nextTraySnapshot(input: {
  readonly previous: readonly DesktopTrayThread[] | null;
  readonly environments: ReadonlyMap<
    EnvironmentId,
    {
      readonly reconnecting: boolean;
      readonly previous: ReadonlyMap<
        ThreadId,
        {
          readonly thread: EnvironmentThreadShell;
          readonly status: ThreadListStatus;
          readonly settled: boolean;
        }
      >;
    }
  >;
  readonly visible: (thread: EnvironmentThreadShell) => boolean;
  readonly broadcastMode: boolean;
  readonly projectTitle: (thread: EnvironmentThreadShell) => string;
}): DesktopTraySnapshot | null {
  const threads: DesktopTrayThread[] = [];
  for (const [environmentId, entry] of input.environments) {
    if (entry.reconnecting) continue;
    for (const { thread, status } of entry.previous.values()) {
      const kind = trayThreadStatus(thread, status);
      if (!kind || thread.archivedAt !== null || !input.visible(thread)) continue;
      const start = Date.parse(
        thread.runtime?.activityStartedAt ?? thread.latestRun?.startedAt ?? "",
      );
      threads.push({
        environmentId,
        threadId: thread.id,
        status: kind,
        startedAt: Number.isFinite(start) ? start : null,
        title: input.broadcastMode ? "" : thread.title,
        project: input.broadcastMode ? "" : input.projectTitle(thread),
      });
    }
  }
  if (sameData(threads, input.previous)) return null;
  // A removed, hidden or disconnected thread is not a completion. An older unread
  // failure should not suppress the next batch's successful completion.
  const active = input.previous?.filter((row) => row.status !== "failed") ?? [];
  const finished =
    active.length > 0 &&
    threads.every((row) => row.status === "failed") &&
    active.every(({ environmentId, threadId }) => {
      const entry = input.environments.get(environmentId);
      const state = entry?.previous.get(threadId);
      return !entry?.reconnecting && state?.settled && !state.thread.source.latestRunQuiet;
    });
  return { threads, finished };
}

/** Whether a row steps back visually: it is busy, or it is read and has nothing new. */
export function shouldRecedeThreadListRow(input: {
  readonly status: ThreadListStatus;
  readonly isUnread: boolean;
  readonly isWoke: boolean;
  readonly isActive: boolean;
  readonly isSelected: boolean;
}): boolean {
  if (
    input.isActive ||
    input.isSelected ||
    input.status === "input" ||
    input.status === "action" ||
    input.status === "request"
  ) {
    return false;
  }
  if (input.status === "preparing" || input.status === "working" || input.status === "waiting") {
    return true;
  }
  if (input.status === "ready" || input.status === "approval") {
    return !input.isUnread && !input.isWoke;
  }
  return false;
}
