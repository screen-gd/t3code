import { ProviderThreadId, RunAttemptId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { createModelSelection } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadStructure } from "./models.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import { describePromptCache, promptCacheApplies, selectThreadPromptCache } from "./promptCache.ts";

const claude = ProviderInstanceId.make("claudeAgent");
const opus = createModelSelection(claude, "claude-opus-4-6");
const providers = [
  {
    instanceId: claude,
    models: [
      {
        slug: opus.model,
        name: "Opus",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              type: "select",
              id: "effort",
              label: "Effort",
              options: [
                { id: "high", label: "High", isDefault: true },
                { id: "max", label: "Max" },
              ],
            },
          ],
        },
      },
    ],
  },
] satisfies ReadonlyArray<Pick<ServerProvider, "instanceId" | "models">>;

const HOUR = 60 * 60_000;
const usage = (updatedAt: string, ttlMs?: number): OrchestrationV2ProviderTurnTokenUsage => ({
  usedTokens: 50_000,
  updatedAt,
  ...(ttlMs === undefined
    ? {}
    : {
        promptCacheTtlMs: ttlMs,
        promptCacheExpiresAt: DateTime.formatIso(
          DateTime.add(DateTime.makeUnsafe(updatedAt), { milliseconds: ttlMs }),
        ),
      }),
});

function thread(
  overrides: {
    readonly lastRunStatus?: string;
    readonly lastUsage?: OrchestrationV2ProviderTurnTokenUsage;
    readonly compactedAt?: string;
    readonly executedModel?: string;
  } = {},
) {
  const providerThreadId = ProviderThreadId.make("provider-thread");
  const run = (id: string, status: string) => ({
    id: RunId.make(id),
    status,
    modelSelection: opus,
  });
  const turn = (id: string, tokenUsage: OrchestrationV2ProviderTurnTokenUsage) => ({
    providerThreadId,
    runAttemptId: RunAttemptId.make(id),
    tokenUsage,
    ...(overrides.executedModel === undefined ? {} : { model: overrides.executedModel }),
  });
  return {
    ...v2Projection,
    thread: { ...v2Projection.thread, activeProviderThreadId: providerThreadId },
    runs: [run("run-1", "completed"), run("run-2", overrides.lastRunStatus ?? "completed")],
    attempts: [
      { id: "attempt-1", runId: "run-1" },
      { id: "attempt-2", runId: "run-2" },
    ],
    providerTurns: [
      turn("attempt-1", usage("2026-06-01T11:00:00.000Z", HOUR)),
      turn("attempt-2", overrides.lastUsage ?? usage("2026-06-01T12:00:00.000Z", HOUR)),
    ],
    visibleTurnItems:
      overrides.compactedAt === undefined
        ? []
        : [
            {
              item: {
                type: "compaction",
                status: "completed",
                providerThreadId,
                completedAt: DateTime.makeUnsafe(overrides.compactedAt),
              },
            },
          ],
  } as unknown as ThreadStructure;
}

describe("prompt cache expiry", () => {
  it("reads the newest request's expiry", () => {
    expect(selectThreadPromptCache(thread())).toMatchObject({
      expiresAtMs: Date.parse("2026-06-01T13:00:00.000Z"),
      ttlMs: HOUR,
    });
  });

  it.each([
    ["the newest reply reports no lifetime", { lastUsage: usage("2026-06-01T12:00:00.000Z") }],
    ["the newest run was rewound", { lastRunStatus: "rolled_back" }],
    ["a run is active", { lastRunStatus: "running" }],
    ["the thread was compacted since", { compactedAt: "2026-06-01T12:01:00.000Z" }],
  ])("is unknown when %s", (_, overrides) => {
    expect(selectThreadPromptCache(thread(overrides))).toBeNull();
  });

  it("applies only to the model and effort that wrote the cache", () => {
    const applies = (selection: ModelSelection, executedModel?: string) =>
      promptCacheApplies(
        selectThreadPromptCache(thread(executedModel === undefined ? {} : { executedModel }))!,
        selection,
        providers,
      );
    const effort = (value: string) => [{ id: "effort", value }];
    expect(applies(opus)).toBe(true);
    expect(applies(createModelSelection(claude, opus.model, effort("high")))).toBe(true);
    expect(applies(createModelSelection(claude, opus.model, effort("max")))).toBe(false);
    expect(applies(createModelSelection(claude, "claude-sonnet-4-6"))).toBe(false);
    expect(applies(createModelSelection(ProviderInstanceId.make("work"), opus.model))).toBe(false);
    expect(applies(opus, "claude-sonnet-4-6")).toBe(false);
  });

  it("belongs to the selection a change during the run switched to", () => {
    const max = createModelSelection(claude, opus.model, [{ id: "effort", value: "max" }]);
    const cache = selectThreadPromptCache(
      thread({
        lastUsage: { ...usage("2026-06-01T12:00:00.000Z", HOUR), promptCacheSelection: max },
      }),
    )!;
    expect(promptCacheApplies(cache, max, providers)).toBe(true);
    expect(promptCacheApplies(cache, opus, providers)).toBe(false);
  });

  it.each([
    [HOUR, 43, "42m", "warm"],
    [HOUR, 6, "5m", "warm"],
    [HOUR, 5, "4m", "expiring"],
    [HOUR, 1, "<1m", "expiring"],
    [HOUR, 0, "Expired", "expired"],
    [5 * 60_000, 2, "1m", "warm"],
    [5 * 60_000, 1, "<1m", "expiring"],
  ])("with a %i ms lifetime in minute %i reads %s", (ttlMs, minutesLeft, label, tone) => {
    expect(describePromptCache(ttlMs, minutesLeft, mSource)).toMatchObject({ label, tone });
  });
});
