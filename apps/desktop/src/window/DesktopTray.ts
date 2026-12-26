import type { DesktopTraySnapshot } from "@t3tools/contracts/ipc";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import { msg } from "gt-i18n";

import * as Electron from "electron";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m, onLocaleChange } from "../i18n/messages.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopWindow from "./DesktopWindow.ts";
import { makeTrayPanel, trayContent } from "./TrayPanel.ts";

export class DesktopTray extends Context.Service<
  DesktopTray,
  {
    readonly initialize: Effect.Effect<void>;
    readonly configure: (settings: ClientSettings) => Effect.Effect<void>;
    readonly update: (snapshot: DesktopTraySnapshot) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopTray") {}

const { logWarning } = makeComponentLogger("desktop-tray");

function attentionIcon(image: Electron.NativeImage) {
  const { width, height } = image.getSize();
  const pixels = image.toBitmap();
  const radius = width * 0.19;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const distance = Math.hypot(width - radius - x, y - radius);
      if (distance <= radius * 1.25) {
        // Electron bitmaps are BGRA on the supported little-endian desktops.
        pixels.set(
          distance <= radius ? [88, 189, 255, 255] : [35, 32, 30, 255],
          (y * width + x) * 4,
        );
      }
    }
  }
  return Electron.nativeImage.createFromBitmap(pixels, { width, height });
}

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const assets = yield* DesktopAssets.DesktopAssets;
  const state = yield* DesktopState.DesktopState;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const configureMutex = yield* Semaphore.make(1);
  let tray: Electron.Tray | null = null;
  let settings = DEFAULT_CLIENT_SETTINGS;
  let threads: DesktopTraySnapshot["threads"] = [];
  let icons: {
    normal: Electron.NativeImage;
    attention: Electron.NativeImage;
    app: Electron.NativeImage;
  } | null = null;
  let completion: Electron.Notification | undefined;
  const content = () =>
    trayContent(
      environment.displayName,
      environment.platform,
      threads,
      settings.trayNotifyOnFinish,
    );

  const run = <E>(action: Effect.Effect<void, E>) => {
    void runPromise(
      action.pipe(Effect.catchCause((cause) => logWarning("tray action failed", { cause }))),
    );
  };

  const dispatch = (action: string) => {
    if (action !== "notify") panel.close();
    if (action === "open") run(desktopWindow.activate);
    else if (action === "quit") run(electronApp.quit);
    else if (action === "settings") run(desktopWindow.dispatchMenuAction("tray-settings"));
    else if (action === "notify")
      run(desktopWindow.dispatchMenuAction("tray-toggle-notify", { reveal: false }));
    else if (
      action.startsWith("thread:") &&
      content().rows.some((row) => action === `thread:${row.key}`)
    ) {
      run(desktopWindow.dispatchMenuAction(`tray-${action}`));
    }
  };
  const panel = makeTrayPanel(environment, electronWindow, dispatch);
  const show = (reminder: boolean) => {
    if (!tray || !icons) return;
    run(
      panel.show(tray, icons.app, reminder, content).pipe(
        Effect.catchCause((cause) => {
          panel.close();
          if (!reminder) dispatch("open");
          return logWarning("could not show tray activity", { cause });
        }),
      ),
    );
  };

  const contextMenu = ({ labels, rows, notify } = content()) => {
    const items: Electron.MenuItemConstructorOptions[] = [
      { label: labels.openApp, click: () => dispatch("open") },
      { label: m(msg("Show activity")), click: () => show(false) },
    ];
    for (const running of [false, true]) {
      const group = rows.filter((row) => (row.status === "running") === running);
      if (!group.length) continue;
      items.push({
        label: `${running ? labels.running : labels.attention} (${group.length})`,
        submenu: group.map((row) => ({
          label: [row.title, row.project, labels[row.status]]
            .filter(Boolean)
            .join(" · ")
            .replaceAll("&", "&&"),
          click: () => dispatch(`thread:${row.key}`),
        })),
      });
    }
    return Electron.Menu.buildFromTemplate([
      ...items,
      { type: "separator" },
      { label: labels.notify, type: "checkbox", checked: notify, click: () => dispatch("notify") },
      { label: labels.settings, click: () => dispatch("settings") },
      { type: "separator" },
      { label: labels.quit, click: () => dispatch("quit") },
    ]);
  };

  const refresh = () => {
    if (!tray || !icons) return;
    const data = content();
    tray.setImage(
      threads.some((thread) => thread.status !== "running") ? icons.attention : icons.normal,
    );
    tray.setToolTip(`${environment.displayName} · ${data.summary}`);
    // Some StatusNotifier hosts expose only the menu, never a click event.
    if (environment.platform === "linux") tray.setContextMenu(contextMenu(data));
    panel.update(data);
  };
  const unsubscribeLocaleChange = onLocaleChange(refresh);

  const destroyTray = Effect.sync(() => {
    const previous = tray;
    tray = null;
    icons = null;
    threads = [];
    panel.close();
    completion?.close();
    completion = undefined;
    previous?.destroy();
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unsubscribeLocaleChange();
    }).pipe(Effect.andThen(Ref.set(state.closeToTray, null)), Effect.andThen(destroyTray)),
  );

  const applyEnabled = Effect.gen(function* () {
    if (tray !== null) {
      refresh();
      return;
    }
    const iconPaths = yield* assets.iconPaths;
    // Tray icons need a real image; a missing or undecodable asset leaves the
    // feature off so window close keeps its normal quit behavior.
    const created = yield* Effect.sync(() => {
      const pngPath = Option.getOrNull(iconPaths.png) ?? Option.getOrNull(iconPaths.ico);
      if (pngPath === null) return null;
      const image = Electron.nativeImage.createFromPath(pngPath);
      if (image.isEmpty()) return null;
      const normal = image.resize({ width: environment.platform === "darwin" ? 18 : 32 });
      icons = { normal, attention: attentionIcon(normal), app: image };
      return new Electron.Tray(normal);
    });
    if (created === null) {
      yield* logWarning("no tray icon image is available; close to tray stays off");
      return;
    }
    tray = created;
    refresh();
    tray.on("click", () => show(false));
    if (environment.platform !== "linux") {
      tray.on("right-click", () => {
        panel.close();
        tray?.popUpContextMenu(contextMenu());
      });
    }
    yield* Ref.set(state.closeToTray, () => {
      panel.close();
      if (settings.trayShowReminder) show(true);
    });
  }).pipe(
    Effect.catchCause((cause) =>
      Ref.set(state.closeToTray, null).pipe(
        Effect.andThen(
          destroyTray.pipe(
            Effect.catchCause((cleanupCause) =>
              logWarning("failed to destroy the unfinished tray", { cause: cleanupCause }),
            ),
          ),
        ),
        Effect.andThen(logWarning("failed to configure the system tray", { cause })),
      ),
    ),
  );

  const applyDisabled = Effect.gen(function* () {
    if (tray === null) return;
    yield* Ref.set(state.closeToTray, null);
    yield* destroyTray;
    const mainWindow = yield* electronWindow.currentMainOrFirst;
    if (
      Option.isSome(mainWindow) &&
      !mainWindow.value.isDestroyed() &&
      !mainWindow.value.isVisible()
    ) {
      yield* desktopWindow.activate.pipe(
        Effect.catchCause((cause) =>
          logWarning("failed to reveal the hidden desktop window", { cause }),
        ),
      );
    }
  });

  return DesktopTray.of({
    initialize: clientSettings.get.pipe(
      Effect.flatMap((stored) => {
        settings = Option.getOrElse(stored, () => DEFAULT_CLIENT_SETTINGS);
        return settings.keepRunningInTray ? applyEnabled : Effect.void;
      }),
      // Covers the read too, so a toggle made meanwhile is applied after it, not overwritten.
      configureMutex.withPermits(1),
      Effect.catch((error) =>
        logWarning("could not read client settings for the tray toggle", {
          message: error.message,
        }),
      ),
      Effect.withSpan("desktop.tray.initialize"),
    ),
    configure: Effect.fn("desktop.tray.configure")(function* (next) {
      yield* configureMutex
        .withPermits(1)(
          Effect.suspend(() => {
            if (
              tray &&
              next.keepRunningInTray &&
              next.trayNotifyOnFinish === settings.trayNotifyOnFinish
            ) {
              settings = next;
              return Effect.void;
            }
            settings = next;
            return next.keepRunningInTray ? applyEnabled : applyDisabled;
          }),
        )
        .pipe(
          Effect.catchCause((cause) => logWarning("failed to update the system tray", { cause })),
        );
    }),
    update: Effect.fn("desktop.tray.update")(function* (snapshot) {
      threads = snapshot.threads;
      if (!tray) return;
      refresh();
      if (
        !snapshot.finished ||
        !settings.trayNotifyOnFinish ||
        !Electron.Notification.isSupported()
      )
        return;
      const main = yield* electronWindow.main;
      if (Option.isNone(main) || (main.value.isVisible() && !main.value.isMinimized())) return;
      panel.close();
      completion?.close();
      completion = new Electron.Notification({
        title: environment.displayName,
        body: m(msg("All agents finished")),
        silent: true,
      });
      completion.on("click", () => dispatch("open"));
      completion.show();
    }),
  });
});

export const layer = Layer.effect(DesktopTray, make);
