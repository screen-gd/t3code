import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { DesktopTraySnapshot } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Electron from "electron";
import { getLocale, msg } from "gt-i18n";

import type { DesktopEnvironment } from "../app/DesktopEnvironment.ts";
import type { ElectronWindow } from "../electron/ElectronWindow.ts";
import { m } from "../i18n/messages.ts";
import { TRAY_PANEL_CHANNEL } from "../ipc/channels.ts";
import template from "./tray.html?raw";

export function trayContent(
  appName: string,
  platform: NodeJS.Platform,
  threads: DesktopTraySnapshot["threads"],
  notify: boolean,
) {
  const running = threads.filter((row) => row.status === "running").length;
  const failed = threads.filter((row) => row.status === "failed").length;
  const waiting = threads.length - running - failed;
  const summary = [
    waiting && m(msg`${{ waiting }} waiting`),
    failed && m(msg`${{ failed }} failed`),
    running && m(msg`${{ running }} running`),
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    appName,
    platform,
    locale: getLocale(),
    notify,
    summary: summary || m(msg("No active agents")),
    rows: threads.map((thread) => ({ ...thread, key: threadKey(thread) })),
    labels: {
      attention: m(msg("Needs attention")),
      running: m(msg("Running")),
      approval: m(msg("Approval required")),
      input: m(msg("Input needed")),
      failed: m(msg("Thread failed")),
      open: m(msg("Open")),
      review: m(msg("Review")),
      settings: platform === "darwin" ? m(msg("Menu bar settings")) : m(msg("Tray settings")),
      notify: m(msg("Notify when all agents finish")),
      openApp: m(msg`Open ${{ appName }}`),
      quit: m(msg`Quit ${{ appName }}`),
      close: m(msg("Dismiss")),
      headline: m(msg`${{ appName }} is still running`),
      message:
        platform === "darwin"
          ? m(msg("Use the T3 icon in the menu bar to reopen the window or quit."))
          : m(msg("Use the T3 icon in the system tray to reopen the window or quit.")),
    },
  };
}

export type TrayPanelData = ReturnType<typeof trayContent> & {
  readonly icon: string;
  readonly reminder: boolean;
  readonly maxHeight: number;
};

/** The auxiliary renderer gets no app bridge, only its own window-scoped action channel. */
export function makeTrayPanel(
  environment: DesktopEnvironment["Service"],
  electronWindow: ElectronWindow["Service"],
  onAction: (action: string) => void,
) {
  let current: Electron.BrowserWindow | undefined;
  let reminder = false;
  let ready = false;
  let maxHeight = 0;
  let icon = "";
  const close = () => {
    const panel = current;
    current = undefined;
    if (panel && !panel.isDestroyed()) panel.destroy();
  };
  const update = (content: ReturnType<typeof trayContent>) => {
    if (!ready || !current || current.isDestroyed()) return;
    current.webContents.send(TRAY_PANEL_CHANNEL, {
      ...content,
      icon,
      reminder,
      maxHeight,
    } satisfies TrayPanelData);
  };
  const show = Effect.fn("desktop.tray.panel")(function* (
    tray: Electron.Tray,
    image: Electron.NativeImage,
    isReminder: boolean,
    content: () => ReturnType<typeof trayContent>,
  ) {
    const toggleOff = current && !reminder && !isReminder;
    close();
    if (toggleOff) return;
    reminder = isReminder;
    ready = false;
    icon = image.resize({ width: 72 }).toDataURL();
    const mac = environment.platform === "darwin";
    // Linux status notifiers do not expose the panel's bounds.
    const bounds = environment.platform === "linux" ? null : tray.getBounds();
    const point = bounds?.width
      ? { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) }
      : Electron.screen.getCursorScreenPoint();
    const area = Electron.screen.getDisplayNearestPoint(point).workArea;
    const width = Math.min(
      area.width - 16,
      reminder ? 390 : mac ? 342 : environment.platform === "linux" ? 352 : 390,
    );
    maxHeight = Math.min(620, area.height - 24);
    const panel = yield* electronWindow.create(
      {
        width,
        height: 100,
        show: false,
        frame: false,
        transparent: true,
        skipTaskbar: true,
        resizable: false,
        alwaysOnTop: true,
        fullscreenable: false,
        ...(mac ? { type: "panel" } : {}),
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          preload: environment.path.join(environment.dirname, "tray-preload.cjs"),
        },
      },
      { auxiliary: true },
    );
    current = panel;
    panel.setMenu(null);
    panel.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    panel.webContents.on("will-navigate", (event) => event.preventDefault());
    panel.once("closed", () => {
      if (current === panel) close();
    });
    panel.on("blur", () => {
      if (current === panel) close();
    });
    panel.webContents.ipc.on(TRAY_PANEL_CHANNEL, (event, value: unknown) => {
      if (current !== panel || event.senderFrame !== panel.webContents.mainFrame) return;
      if (typeof value === "string") {
        onAction(value);
        return;
      }
      if (typeof value !== "number" || !Number.isFinite(value)) return;
      const height = Math.min(maxHeight, Math.max(1, Math.ceil(value)));
      const right = area.x + area.width - width - 10;
      const x = reminder
        ? right
        : Math.max(area.x + 10, Math.min(right, Math.round(point.x - width / 2)));
      const above = reminder ? !mac : point.y > area.y + area.height / 2;
      const y = above ? area.y + area.height - height - 10 : area.y + 8;
      panel.setBounds({ x, y, width, height });
      if (panel.isVisible()) return;
      if (reminder) {
        panel.showInactive();
      } else {
        panel.show();
        panel.focus();
      }
    });
    yield* Effect.promise(async () => {
      try {
        await panel.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(template)}`);
      } catch (error) {
        // A second click can destroy this panel while its first document loads.
        if (current === panel) throw error;
      }
    });
    if (current !== panel) return;
    ready = true;
    update(content());
  });
  return { show, close, update };
}
