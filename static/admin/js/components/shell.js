/** The frame every screen sits in: the sidebar and the top bar. */

import { h, icon, mark, fill } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { themeButton } from "/assets/shared/js/theme.js";
import { act, iconButton, openOverlay } from "/assets/shared/js/components/ui.js";

const saves = (data) => data.cloudSaves.committed + data.backups.total + data.emulationSaves.total;

/** Adding a screen: one entry here, one route in main.js, one view file. */
export const NAV = [
  [
    { route: "/", label: "Overview", icon: "layout-dashboard" },
    { route: "/users", label: "Users", icon: "users", count: (data) => data.users.total },
    { route: "/saves", label: "Saves", icon: "save", count: saves },
    { route: "/games", label: "Games", icon: "gamepad-2", count: (data) => data.library.games },
    /* Only the ones waiting for a decision, and only when there are any. */
    { route: "/reports", label: "Reports", icon: "flag", due: true, count: (data) => data.souvenirs.openReports || null },
    { route: "/events", label: "History", icon: "history" },
  ],
  [
    { route: "/storage", label: "Storage", icon: "hard-drive" },
    { route: "/maintenance", label: "Maintenance", icon: "wrench" },
    { route: "/schedule", label: "Schedule", icon: "calendar-clock" },
    { route: "/webhooks", label: "Webhooks", icon: "webhook" },
    { route: "/settings", label: "Settings", icon: "sliders-horizontal" },
  ],
];

/** The keys that open the search, as this computer writes them. */
export const SEARCH_KEYS = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";

/** The sidebar's content. Built twice: beside the page, and in the drawer
 *  that replaces it on a small screen. */
function sidebar() {
  const items = [];
  const link = (item) => {
    const count = h("span", { class: `count${item.due ? " due" : ""}` });
    const node = h("a", { href: `#${item.route}` }, icon(item.icon), item.label, count);
    items.push({ item, node, count });
    return node;
  };

  const version = h("span");
  const uptime = h("span");
  const address = h("span", { class: "mono cut" });

  const node = h(
    "div",
    { class: "side-in" },
    h("a", { class: "brand", href: "#/" }, mark(), "Hydra Server"),
    h("nav", { class: "nav", "aria-label": "Data" }, ...NAV[0].map(link)),
    h("nav", { class: "nav", "aria-label": "Server" }, ...NAV[1].map(link)),
    h(
      "div",
      { class: "server-info" },
      version,
      uptime,
      address,
      /* The homepage: its button sets a launcher up for this server. */
      h(
        "a",
        {
          href: "/",
          target: "_blank",
          rel: "noopener",
          title: "A page to share with players. Its button sets Hydra up to use this server.",
        },
        icon("link-2"),
        "Launcher setup page",
      ),
    ),
  );

  return {
    node,
    setActive(path) {
      for (const { item, node } of items) {
        const active = item.route === "/" ? path === "/" : path === item.route || path.startsWith(`${item.route}/`);
        if (active) node.setAttribute("aria-current", "page");
        else node.removeAttribute("aria-current");
      }
    },
    setOverview(data) {
      for (const { item, count } of items) {
        const value = item.count?.(data);
        count.textContent = value === undefined || value === null ? "" : fmt.compact(value);
      }
      version.textContent = `Version ${data.server.version}`;
      uptime.textContent = `Up ${fmt.duration(data.server.uptimeSeconds)}`;
      address.textContent = data.server.publicUrl;
      address.title = data.server.publicUrl;
    },
  };
}

/** @param handlers `onSearch`, `onReload` and `onSignOut`; the last two may
 *  return a promise, which the button waits for. */
export function createShell({ onSearch, onReload, onSignOut }) {
  const side = sidebar();
  let path = "/";
  let data = null;

  const openMenu = () => {
    const menu = sidebar();
    menu.setActive(path);
    if (data) menu.setOverview(data);
    const close = openOverlay("drawer menu-drawer", "Menu", menu.node, { keep: true });
    /* Also for the screen that is already open. */
    menu.node.addEventListener("click", (event) => {
      if (event.target.closest("a")) close();
    });
  };

  const title = h("h1", {});
  const actions = h("div", { class: "row" });
  const content = h("main", { class: "page", tabindex: "-1" });

  const top = h(
    "header",
    { class: "top" },
    h(
      "div",
      { class: "top-in" },
      h("button", { type: "button", class: "icon-btn menu-button", "aria-label": "Menu", onclick: openMenu }, icon("menu")),
      title,
      actions,
      h(
        "button",
        { type: "button", class: "search-button", "aria-label": "Search", title: `Search (${SEARCH_KEYS})`, onclick: onSearch },
        icon("search"),
        h("span", { text: "Search" }),
        h("kbd", { text: SEARCH_KEYS }),
      ),
      iconButton("rotate-cw", "Reload", { onclick: (event) => act(event.currentTarget, onReload) }),
      themeButton(),
      iconButton("log-out", "Sign out", { onclick: (event) => act(event.currentTarget, onSignOut) }),
    ),
  );

  const root = h("div", { class: "app" }, h("aside", { class: "side" }, side.node), h("div", { class: "main" }, top, content));

  return {
    root,
    content,

    /** `crumbs` are the screens above this one: `[["Users", "/users"]]`. */
    setHeader({ title: name, crumbs = [], actions: buttons = null }) {
      fill(
        title,
        ...crumbs.flatMap(([label, href]) => [
          h("a", { href: `#${href}`, text: label }),
          h("span", { class: "slash", "aria-hidden": "true", text: "/" }),
        ]),
        h("span", { class: "cut", text: name ?? "" }),
      );
      fill(actions, buttons);
      document.title = name && name !== "Overview" ? `${name}, Hydra Server` : "Hydra Server admin";
    },

    setActive(next) {
      path = next;
      side.setActive(path);
    },

    setOverview(next) {
      data = next;
      side.setOverview(data);
    },
  };
}
