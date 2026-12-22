/**
 * Boot and wiring.
 *
 * Routes map to view modules. What a view is and when its `load` runs is in
 * shared/js/stage.js. Adding a screen means adding a file, a route here and an
 * entry in the sidebar (components/shell.js).
 */

import { api, events } from "/assets/shared/js/api.js";
import { register, start } from "/assets/shared/js/router.js";
import { createStage } from "/assets/shared/js/stage.js";
import { createShell } from "/assets/admin/js/components/shell.js";
import { openPalette } from "/assets/admin/js/components/palette.js";
import { overview as loadOverview, invalidate } from "/assets/admin/js/store.js";

import { login, disabled } from "/assets/admin/js/views/login.js";
import overview from "/assets/admin/js/views/overview.js";
import history from "/assets/admin/js/views/events.js";
import users from "/assets/admin/js/views/users.js";
import user from "/assets/admin/js/views/user.js";
import saves from "/assets/admin/js/views/saves.js";
import games, { game } from "/assets/admin/js/views/games.js";
import reports from "/assets/admin/js/views/reports.js";
import storage from "/assets/admin/js/views/storage.js";
import maintenance from "/assets/admin/js/views/maintenance.js";
import schedule from "/assets/admin/js/views/schedule.js";
import webhooks from "/assets/admin/js/views/webhooks.js";
import settings from "/assets/admin/js/views/settings.js";

register("/", overview);
register("/events", history);
register("/users", users);
register("/users/:id", user);
register("/saves", saves);
register("/games", games);
register("/games/:shop/:objectId", game);
register("/reports", reports);
register("/storage", storage);
register("/maintenance", maintenance);
register("/schedule", schedule);
register("/webhooks", webhooks);
register("/settings", settings);

const app = document.getElementById("app");
let shell = null;
let stage = null;

async function boot() {
  try {
    await api.get("/admin/api/session");
    showApp();
  } catch (error) {
    if (error.status === 403) app.replaceChildren(disabled(error.message));
    else showLogin(error.status === 401 ? "" : error.message);
  } finally {
    app.removeAttribute("aria-busy");
  }
}

function showLogin(message) {
  stage?.clear();
  shell = null;
  stage = null;
  document.title = "Hydra Server admin";
  app.replaceChildren(login({ onSuccess: showApp, message }));
  app.querySelector("input")?.focus();
}

function showApp() {
  shell = createShell({
    onSearch: openPalette,
    onReload: () => {
      invalidate();
      refreshChrome();
      return stage.refresh();
    },
    onSignOut: async () => {
      if ((await stage.mayLeave()) === false) return;
      await api.post("/admin/api/logout");
      showLogin();
    },
  });
  stage = createStage({
    host: shell.content,
    frame: shell.root,
    setHeader: shell.setHeader,
    onRoute: (route) => shell.setActive(route.path),
    onChange: () => {
      invalidate();
      refreshChrome();
    },
  });
  app.replaceChildren(shell.root);
  refreshChrome();
  start(stage);
}

let asked = 0;
async function refreshChrome() {
  const mine = (asked += 1);
  try {
    const data = await loadOverview();
    /* An older answer can come in last. */
    if (mine === asked) shell?.setOverview(data);
  } catch (_) {
    /* The counts are a courtesy; failing to get them must not get in the way
       of the screen beside them. */
  }
}

/* The boot probe is expected to 401 on a fresh browser; only a session that
   ends in the middle of something needs explaining. */
events.addEventListener("unauthorized", () => {
  if (shell) showLogin("Your session ended. Sign in again to carry on.");
});

addEventListener("keydown", (event) => {
  if (!shell || event.altKey || event.shiftKey) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openPalette();
  }
});

boot();
