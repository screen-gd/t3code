import { useAtomValue } from "@effect/atom-react";
import {
  describePromptCache,
  promptCacheApplies,
  selectThreadPromptCache,
  type ThreadPromptCache,
} from "@t3tools/client-runtime/state/prompt-cache";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { Text } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useCountdownClock } from "../../lib/useSecondClock.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";

/** The prompt cache a send with `selection` would reuse, or null while its expiry is unknown. */
export function usePromptCache(
  threadRef: ScopedThreadRef,
  selection: ModelSelection | null,
  config: Pick<ServerConfig, "providers"> | null,
): ThreadPromptCache | null {
  const cache = useAtomValue(
    environmentThreadDetails.structureValueAtom(threadRef, selectThreadPromptCache),
  );
  return cache !== null &&
    selection !== null &&
    promptCacheApplies(cache, selection, config?.providers ?? [])
    ? cache
    : null;
}

/** apps/mobile's prompt cache timer. A tap explains it, as hovering does on web. */
export function PromptCacheControl(props: {
  readonly environmentId: EnvironmentId;
  readonly cache: ThreadPromptCache;
}) {
  const m = useMessages();
  const theme = useTheme();
  const minutesLeft = useCountdownClock(props.environmentId, props.cache.expiresAtMs);
  const { tone, label, title, detail } = describePromptCache(props.cache.ttlMs, minutesLeft, m);
  const expiring = tone === "expiring";
  return (
    <Pressable
      onPress={() => void showAlert(title, detail)}
      accessibilityTitle={title}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        height: 40,
        paddingLeft: 6,
        paddingRight: 6,
        flexShrink: 0,
      }}
    >
      <Icon name="timer" size={14} color={expiring ? theme.warning : theme.iconSubtle} />
      <Text
        fontSize={13}
        fontWeight="medium"
        color={expiring ? theme.warning : theme.muted}
        numberOfLines={1}
        iosRenderer="label"
        layout={{ minWidth: 28 }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
