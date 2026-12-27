import { ipcRenderer } from "electron";
import { TRAY_PANEL_CHANNEL } from "./ipc/channels.ts";
import type { TrayPanelData } from "./window/TrayPanel.ts";

const marks = {
  approval: "M12 2 4 5v6q0 7 8 11 8-4 8-11V5Z M9.5 9a2.5 2.5 0 1 1 4 2L12 12.5V13 M12 16h.01",
  input: "M4 3h16q2 0 2 2v11q0 2-2 2H9l-6 4V5q0-2 1-2ZM9 9q3-6 6 0l-3 3m0 2h.01",
  failed: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M9 9l6 6m0-6-6 6",
  running: "M22 12A10 10 0 1 1 15 2.46",
};

function element(selector: string, root: ParentNode = document) {
  const node = root.querySelector<HTMLElement>(selector);
  if (!node) throw new Error(`Missing tray element: ${selector}`);
  return node;
}

window.addEventListener("DOMContentLoaded", () => {
  const send = (value: string | number) => ipcRenderer.send(TRAY_PANEL_CHANNEL, value);
  const active = element("#active");
  const runs = element("#runs");
  const needs = element("#needs");
  const template = document.querySelector("template");
  if (!template) return;
  let expanded = false;
  let timer: number | undefined;
  let dismiss: number | undefined;
  const toggleRuns = () => {
    active.setAttribute("aria-expanded", String(expanded));
    runs.hidden = !active.hidden && !expanded;
  };
  active.onclick = () => {
    expanded = !expanded;
    toggleRuns();
  };
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const action = event.target.closest<HTMLElement>("[data-action]")?.dataset.action;
    if (action) send(action);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") send("close");
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const items = Array.from(document.querySelectorAll("button")).filter(
      (button) => button.offsetHeight > 0,
    );
    const index = items.findIndex((button) => button === document.activeElement);
    const next = event.key === "ArrowDown" ? index + 1 : (index < 0 ? 0 : index) - 1;
    items[(next + items.length) % items.length]?.focus();
    event.preventDefault();
  });
  const observer = new ResizeObserver(() => send(element("main").getBoundingClientRect().height));
  ipcRenderer.on(TRAY_PANEL_CHANNEL, (_event, data: TrayPanelData) => {
    const { labels, reminder, platform } = data;
    if (reminder && dismiss === undefined) {
      dismiss = window.setTimeout(() => send("close"), 9000);
    }
    document.documentElement.lang = data.locale;
    document.body.className = reminder ? `${platform} reminder` : platform;
    document.body.style.setProperty("--limit", `${data.maxHeight}px`);
    element("img").setAttribute("src", data.icon);
    element("#app").textContent = data.appName;
    element("#summary").textContent = data.summary;
    element("#attention").textContent = labels.attention;
    element("#running").textContent = labels.running;
    element("#notify").textContent = labels.notify;
    element("#quit").textContent = labels.quit;
    element("#shortcut").textContent = platform === "darwin" ? "⌘Q" : "Ctrl+Q";
    element("#headline").textContent = labels.headline;
    element("#message").textContent = labels.message;
    element("#settings").textContent = labels.settings;
    element("header button").title = labels.settings;
    element('[data-action="close"]').title = labels.close;
    element('[data-action="close"]').hidden = !reminder;
    element('[data-action="notify"]').setAttribute("aria-checked", String(data.notify));
    for (const button of document.querySelectorAll(".open")) button.textContent = labels.openApp;
    for (const node of document.querySelectorAll<HTMLElement>("nav")) node.hidden = reminder;
    element("article").hidden = element("footer").hidden = !reminder;
    element("section").hidden = reminder || data.rows.length === 0;
    const focused =
      document.activeElement instanceof HTMLElement ? document.activeElement.dataset.action : null;
    runs.replaceChildren();
    needs.replaceChildren();
    const clocks: Array<() => void> = [];
    for (const row of reminder ? [] : data.rows) {
      const node = element("button", template.content).cloneNode(true);
      if (!(node instanceof HTMLElement)) continue;
      node.dataset.action = `thread:${row.key}`;
      element("svg", node).classList.add(row.status);
      element("path", node).setAttribute("d", marks[row.status]);
      element(".grow span", node).textContent = row.title || labels[row.status];
      const review = row.status === "approval" || row.status === "input";
      const paint = () => {
        let detail = labels[row.status];
        if (row.status === "running" && row.startedAt !== null) {
          // oxlint-disable-next-line effecttsgo/global-date -- The sandboxed preload has no Effect runtime.
          const seconds = Math.max(0, Math.floor((Date.now() - row.startedAt) / 1000));
          detail = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
        }
        const subtitle = [row.project, detail].filter(Boolean).join(" · ");
        element("small", node).textContent = subtitle;
        node.title = `${row.title}\n${subtitle}`;
        element(".meta span", node).textContent = review
          ? labels.review
          : platform === "darwin"
            ? detail
            : labels.open;
      };
      paint();
      if (row.status === "running" && row.startedAt !== null) clocks.push(paint);
      (row.status === "running" ? runs : needs).append(node);
      if (focused === node.dataset.action) node.focus({ preventScroll: true });
    }
    window.clearInterval(timer);
    if (clocks.length)
      timer = window.setInterval(() => {
        for (const paint of clocks) paint();
      }, 1000);
    element("#attention").hidden = !needs.childElementCount;
    active.hidden = platform !== "linux" || !runs.childElementCount;
    element("span", active).textContent = `${labels.running} (${runs.childElementCount})`;
    element("#running").hidden = !active.hidden || !runs.childElementCount;
    toggleRuns();
    observer.observe(element("main"));
  });
});
