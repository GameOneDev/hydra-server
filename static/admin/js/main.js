/**
 * Boot and wiring.
 *
 * Routes map to view modules; a view exports `title`, optional `subtitle`,
 * and `render(ctx)` returning a node. Adding a screen means adding a file and
 * one line here — nothing else in the panel needs to know about it.
 */

import { api, events } from "/assets/shared/js/api.js";
import { register, current, start, navigate } from "/assets/shared/js/router.js";
import { createShell } from "/assets/admin/js/components/shell.js";
import { openPalette } from "/assets/admin/js/components/palette.js";
import { overview as loadOverview, invalidate, store } from "/assets/admin/js/store.js";
import { toast, skeleton } from "/assets/shared/js/components/ui.js";
import { h } from "/assets/shared/js/dom.js";
import { hideTip } from "/assets/shared/js/components/charts.js";

import login, { closedCard } from "/assets/admin/js/views/login.js";
import overview from "/assets/admin/js/views/overview.js";
import eventsView from "/assets/admin/js/views/events.js";
import users from "/assets/admin/js/views/users.js";
import user from "/assets/admin/js/views/user.js";
import saves from "/assets/admin/js/views/saves.js";
import games from "/assets/admin/js/views/games.js";
import reports from "/assets/admin/js/views/reports.js";
import storage from "/assets/admin/js/views/storage.js";
import maintenance from "/assets/admin/js/views/maintenance.js";
import schedule from "/assets/admin/js/views/schedule.js";
import webhooks from "/assets/admin/js/views/webhooks.js";
import settings from "/assets/admin/js/views/settings.js";

register("/", overview);
register("/events", eventsView);
register("/users", users);
register("/users/:id", user);
register("/saves", saves);
register("/games", games);
register("/games/:shop/:objectId", games.detail);
register("/reports", reports);
register("/storage", storage);
register("/maintenance", maintenance);
register("/schedule", schedule);
register("/webhooks", webhooks);
register("/settings", settings);

const app = document.getElementById("app");
let shell = null;
let renderToken = 0;
/* The boot probe is *expected* to 401 on a fresh browser; only a session that
   dies mid-use is worth interrupting the operator about. */
let signedIn = false;

/* Remembers, for this tab, that the last session came from the launcher — so
   a reload after it was revoked says "reopen from Hydra", not "password". */
const LAUNCHER_KEY = "hydra-admin-launcher-session";

function rememberLauncher(launcher) {
  try {
    if (launcher) sessionStorage.setItem(LAUNCHER_KEY, "1");
    else sessionStorage.removeItem(LAUNCHER_KEY);
  } catch (_) {
    /* storage off: the fallback is the password form */
  }
}

function wasLauncher() {
  try {
    return sessionStorage.getItem(LAUNCHER_KEY) === "1";
  } catch (_) {
    return false;
  }
}

async function boot() {
  try {
    store.session = await api.get("/admin/api/session");
    showApp();
  } catch (error) {
    if (error.status === 403) {
      /* The panel is switched off entirely — say so instead of looping on a
         login form that can never succeed. */
      app.replaceChildren(
        h("div", { class: "login-page" }, h("div", { class: "login-card" },
          h("h1", { text: "Admin panel disabled" }),
          h("p", { class: "muted small", text: error.message }))),
      );
      return;
    }
    if (wasLauncher()) {
      showEnded();
      return;
    }
    await showLogin();
  } finally {
    app.removeAttribute("aria-busy");
  }
}

async function showLogin() {
  signedIn = false;
  store.session = null;
  /* Which ways in the server offers; a failure means assume the password. */
  const options = await api.get("/admin/api/login").catch(() => undefined);
  app.replaceChildren(login.render({ onSuccess: signedInWithPassword, options }));
}

/** A launcher session ended: revoked, expired or signed out. The way back
 *  is the launcher, never a password the account may not have. */
async function showEnded() {
  signedIn = false;
  store.session = null;
  const card = (action) =>
    closedCard({
      title: "Admin session ended",
      message: "Your admin session ended — reopen the admin panel from Hydra.",
      action,
    });
  app.replaceChildren(card());

  /* A server that also has a password can offer it, for whoever has it. */
  const options = await api.get("/admin/api/login").catch(() => undefined);
  if (options?.password && !signedIn) {
    app.replaceChildren(
      card({
        label: "Sign in with the admin password",
        onClick: () => {
          rememberLauncher(false);
          showLogin();
        },
      }),
    );
  }
}

async function signedInWithPassword() {
  store.session = await api.get("/admin/api/session").catch(() => null);
  showApp();
}

function showApp() {
  signedIn = true;
  rememberLauncher(store.session?.method === "launcher");
  shell = createShell({ onSearch: openPalette, session: store.session, onSignedOut });
  app.replaceChildren(shell.root);
  start(renderRoute);
  refreshChrome();
}

async function refreshChrome() {
  try {
    shell?.setOverview(await loadOverview());
  } catch (_) {
    /* The chrome is decoration; a failed poll must not blank the screen. */
  }
}

async function renderRoute() {
  const route = current();
  hideTip();

  if (!route.view) {
    navigate("/", { replace: true });
    return;
  }

  const token = ++renderToken;
  shell.setActive(route.path);
  shell.setHeader({
    title: typeof route.view.title === "function" ? route.view.title(route) : route.view.title,
    subtitle: typeof route.view.subtitle === "function" ? route.view.subtitle(route) : route.view.subtitle,
  });
  shell.content.replaceChildren(h("section", { class: "card" }, skeleton(5)));

  const ctx = {
    ...route,
    setHeader: (header) => {
      if (token === renderToken) shell.setHeader(header);
    },
    /** Re-runs the whole screen — for actions whose result is the new state. */
    refresh: () => {
      invalidate();
      renderRoute();
      refreshChrome();
    },
    /** Updates the sidebar only, for actions that print their own result and
     *  would lose it to a re-render. */
    refreshChrome: () => {
      invalidate();
      refreshChrome();
    },
  };

  try {
    const node = await route.view.render(ctx);
    /* A slow view whose route has since changed must not paint over the
       screen that replaced it. */
    if (token !== renderToken) return;
    shell.content.replaceChildren(node);
  } catch (error) {
    if (token !== renderToken || error.status === 401) return;
    shell.content.replaceChildren(
      h("section", { class: "card" },
        h("div", { class: "empty" },
          h("div", { class: "title", text: "Couldn't load this screen" }),
          h("div", { class: "small muted", text: error.message }),
          h("button", { class: "btn", text: "Try again", onclick: () => renderRoute() }))),
    );
  }
}

function onSignedOut() {
  if (store.session?.method === "launcher") {
    showEnded();
    return;
  }
  rememberLauncher(false);
  location.reload();
}

events.addEventListener("unauthorized", () => {
  if (!signedIn) return;
  if (store.session?.method === "launcher") {
    showEnded();
    return;
  }
  toast("Session expired — sign in again", "critical");
  showLogin();
});

addEventListener("hydra:refresh", () => {
  invalidate();
  renderRoute();
  refreshChrome();
});

addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openPalette();
  }
});

boot();
