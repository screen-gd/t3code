import {
  describePromptCache,
  type ThreadPromptCache,
} from "@t3tools/client-runtime/state/prompt-cache";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";
import { TimerIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import { type PromptCacheTarget, usePromptCache, usePromptCacheText } from "./usePromptCache";

/** Time left on the thread's prompt cache; nothing while that is unknown. */
export function ComposerPromptCacheTimer(target: PromptCacheTarget) {
  const cache = usePromptCache(target);
  return cache ? (
    <PromptCacheControl environmentId={target.threadRef.environmentId} cache={cache} />
  ) : null;
}

function PromptCacheControl(props: {
  readonly environmentId: EnvironmentId;
  readonly cache: ThreadPromptCache;
}) {
  const gt = useGT();
  const m = useMessages();
  const { tone, label, title, detail } = usePromptCacheText(props.environmentId, props.cache);
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        render={
          <ComposerControl
            aria-label={title}
            // The model name needs the room more on a narrow composer.
            className="@max-[480px]/composer-surface:-ms-1 @max-[480px]/composer-surface:gap-1 @max-[480px]/composer-surface:px-1 @max-[480px]/composer-surface:text-sm"
          />
        }
      >
        <ComposerControlIcon icon={TimerIcon} />
        <span
          data-composer-control-label
          className={cn(
            "grid text-start font-normal tabular-nums",
            tone === "expiring" ? "text-warning-foreground" : "text-muted-foreground",
          )}
        >
          {tone === "expired" ? (
            <span className="col-start-1 row-start-1 @max-[480px]/composer-surface:hidden">
              {gt`Cache expired`}
            </span>
          ) : null}
          <span
            className={cn(
              "col-start-1 row-start-1",
              tone === "expired" && "hidden @max-[480px]/composer-surface:block",
            )}
          >
            {label}
          </span>
          {tone === "expired"
            ? null
            : [59 * 60, 59].map((seconds) => (
                // Holds the widest reading's width, so the row never shifts on a tick.
                <span key={seconds} aria-hidden className="invisible col-start-1 row-start-1">
                  {describePromptCache(props.cache.ttlMs, seconds, m).label}
                </span>
              ))}
        </span>
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" tooltipStyle initialFocus={false}>
        <div className="flex max-w-64 flex-col gap-0.5">
          <span>{title}</span>
          <span className="text-muted-foreground">{detail}</span>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
