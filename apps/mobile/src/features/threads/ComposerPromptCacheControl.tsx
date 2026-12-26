import {
  describePromptCache,
  type ThreadPromptCache,
} from "@t3tools/client-runtime/state/prompt-cache";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react-native";

import { ComposerInlineControl } from "../../components/ComposerToolbar";
import * as Dialog from "../../components/ui/Dialog";
import { useVisibleCountdown } from "./use-visible-second-clock";

/** Time left on the thread's prompt cache. A tap explains it, as hovering does on web. */
export function ComposerPromptCacheControl(props: {
  readonly environmentId: EnvironmentId;
  readonly cache: ThreadPromptCache;
  readonly size: "regular" | "large";
}) {
  const m = useMessages();
  const minutesLeft = useVisibleCountdown(props.environmentId, props.cache.expiresAtMs);
  const { tone, label, title, detail } = describePromptCache(props.cache.ttlMs, minutesLeft, m);
  return (
    <ComposerInlineControl
      size={props.size}
      icon="timer"
      label={label}
      labelMinWidth={props.size === "large" ? 34 : 30}
      {...(tone === "expiring" ? { tone: "warning" as const } : {})}
      showChevron={false}
      accessibilityLabel={title}
      onPress={() => Dialog.alert(title, detail)}
    />
  );
}
