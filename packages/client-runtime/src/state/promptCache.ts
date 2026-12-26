import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  buildProviderOptionSelectionsFromDescriptors,
  createModelSelection,
  draftModelPickMatchesThread,
  getProviderOptionDescriptors,
} from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { type ThreadStructure, threadRunStatusIsActive } from "./models.ts";

export interface ThreadPromptCache {
  /** Epoch ms on the environment's clock. */
  readonly expiresAtMs: number;
  readonly ttlMs: number;
  /** The selection the cache was written with. */
  readonly selection: ModelSelection;
  readonly executedModel: string | undefined;
}

/**
 * The prompt cache an idle thread's next message would reuse, or null when its expiry is unknown.
 * Null while a run is active too: every request renews the cache, so its expiry keeps moving.
 */
export function selectThreadPromptCache(
  projection: Pick<
    ThreadStructure,
    "thread" | "runs" | "attempts" | "providerTurns" | "visibleTurnItems"
  > | null,
): ThreadPromptCache | null {
  if (projection === null) return null;
  const { activeProviderThreadId } = projection.thread;
  if (
    activeProviderThreadId === null ||
    projection.runs.some((run) => threadRunStatusIsActive(run.status) && run.queueHeld !== true)
  ) {
    return null;
  }
  // Rewound turns count here, unlike in the context usage: the newest request decides the expiry,
  // and once it is rewound nothing reports how long the kept history stays cached.
  const turn = projection.providerTurns
    .filter((candidate) => candidate.providerThreadId === activeProviderThreadId)
    .reduce<ThreadStructure["providerTurns"][number] | null>(
      (latest, candidate) =>
        candidate.tokenUsage !== undefined &&
        (latest?.tokenUsage === undefined ||
          Date.parse(candidate.tokenUsage.updatedAt) >= Date.parse(latest.tokenUsage.updatedAt))
          ? candidate
          : latest,
      null,
    );
  const usage = turn?.tokenUsage;
  if (usage?.promptCacheExpiresAt === undefined || usage.promptCacheTtlMs === undefined) {
    return null;
  }
  const attempt = projection.attempts.find((candidate) => candidate.id === turn?.runAttemptId);
  const run = projection.runs.find((candidate) => candidate.id === attempt?.runId);
  if (run === undefined || run.status === "rolled_back") return null;
  const reportedAtMs = Date.parse(usage.updatedAt);
  const compacted = projection.visibleTurnItems.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.status === "completed" &&
      (item.providerThreadId === null || item.providerThreadId === activeProviderThreadId) &&
      DateTime.toEpochMillis(item.completedAt ?? item.updatedAt) > reportedAtMs,
  );
  const expiresAtMs = Date.parse(usage.promptCacheExpiresAt);
  if (compacted || !Number.isFinite(expiresAtMs)) return null;
  return {
    expiresAtMs,
    ttlMs: usage.promptCacheTtlMs,
    selection: usage.promptCacheSelection ?? run.modelSelection,
    executedModel: turn?.model,
  };
}

/** Whether a message sent with `selection` reuses the cache. Another model or effort starts its own. */
export function promptCacheApplies(
  cache: ThreadPromptCache,
  selection: ModelSelection,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "models">>,
): boolean {
  if (cache.selection.instanceId !== selection.instanceId) return false;
  const model = providers
    .find((provider) => provider.instanceId === selection.instanceId)
    ?.models.find((candidate) => candidate.slug === selection.model);
  // A steer can switch models mid-run. A custom model's own name never matches the reported one.
  if (
    model?.isCustom === false &&
    cache.executedModel !== undefined &&
    cache.executedModel !== selection.model
  ) {
    return false;
  }
  // Clients leave an untouched option out, so an unset one compares as the model's default.
  const caps = model?.capabilities;
  const withDefaults = (value: ModelSelection) =>
    caps
      ? createModelSelection(
          value.instanceId,
          value.model,
          buildProviderOptionSelectionsFromDescriptors(
            getProviderOptionDescriptors({ caps, selections: value.options }),
          ),
        )
      : value;
  return draftModelPickMatchesThread(withDefaults(selection), withDefaults(cache.selection));
}

export type PromptCacheTone = "warm" | "expiring" | "expired";

/** What clients show for a cache with `minutesLeft`, as `countdownClock` reports it. */
export function describePromptCache(ttlMs: number, minutesLeft: number, resolve: M) {
  const minutes = Math.min(minutesLeft, Math.ceil(ttlMs / 60_000));
  if (minutes <= 0) {
    return {
      tone: "expired" as PromptCacheTone,
      label: resolve(msg({ context: "the prompt cache has expired" })`Expired`),
      title: resolve(msg("Prompt cache expired")),
      detail: resolve(msg("Your next message re-reads the whole conversation at full price.")),
    };
  }
  const label =
    minutes === 1
      ? resolve(msg({ context: "time until the prompt cache expires, under a minute" })`<1m`)
      : resolve(
          msg({
            context: "time until the prompt cache expires, minutes",
          })`${{ minutes: minutes - 1 }}m`,
        );
  return {
    tone: (minutes <= (ttlMs > 5 * 60_000 ? 5 : 1) ? "expiring" : "warm") as PromptCacheTone,
    label,
    title:
      minutes === 1
        ? resolve(msg("Prompt cache expires in less than a minute"))
        : resolve(msg`Prompt cache expires in about ${{ time: label }}`),
    detail: resolve(
      msg("After that, your next message re-reads the whole conversation at full price."),
    ),
  };
}
