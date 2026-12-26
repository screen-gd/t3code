import { useAtomValue } from "@effect/atom-react";
import { countdownClock } from "@t3tools/client-runtime/clock";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  describePromptCache,
  promptCacheApplies,
  selectThreadPromptCache,
  type ThreadPromptCache,
} from "@t3tools/client-runtime/state/prompt-cache";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { useMessages } from "gt-react";
import { useSyncExternalStore } from "react";

import { useOwnerWindow } from "../../lib/ownerWindow";
import { visibleClock } from "../../lib/visibleClock";
import { useThreadStructureValue } from "../../state/entities";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useFreshSessionArmed } from "./freshSessionArms";

export interface PromptCacheTarget {
  readonly threadRef: ScopedThreadRef;
  /** What the next message runs on. */
  readonly selection: ModelSelection | null;
}

/** The prompt cache the next message would reuse, or null while its expiry is unknown. */
export function usePromptCache({ threadRef, selection }: PromptCacheTarget) {
  const cache = useThreadStructureValue(threadRef, selectThreadPromptCache);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(threadRef.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const freshSession = useFreshSessionArmed(scopedThreadKey(threadRef));
  return cache !== null &&
    selection !== null &&
    !freshSession &&
    promptCacheApplies(cache, selection, providers)
    ? cache
    : null;
}

export function usePromptCacheText(
  environmentId: EnvironmentId,
  { expiresAtMs, ttlMs }: ThreadPromptCache,
) {
  const m = useMessages();
  const view = useOwnerWindow();
  const clock = visibleClock(countdownClock(environmentId, expiresAtMs), view);
  const secondsLeft = useSyncExternalStore(clock.subscribe, clock.getSnapshot);
  return describePromptCache(ttlMs, secondsLeft, m);
}
