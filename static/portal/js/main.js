/**
 * The player's own view of what this server keeps for them.
 *
 * The same foundation as the admin panel with a fraction of the surface: see
 * what you have here, download it, delete it. Nothing is loaded from the admin
 * panel; what both need is in shared/. Adding a screen means a file, a route
 * and an entry in NAV.
 */

import { api, events } from "/assets/shared/js/api.js";
import { h, icon, mark } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { register, start } from "/assets/shared/js/router.js";
import { createStage } from "/assets/shared/js/stage.js";
import { themeButton } from "/assets/shared/js/theme.js";
import { act, avatar, iconButton, toast, twoLines } from "/assets/shared/js/components/ui.js";

import { login, unavailable } from "/assets/portal/js/views/login.js";
import home from "/assets/portal/js/views/home.js";
import saves, { game } from "/assets/portal/js/views/saves.js";
import library from "/assets/portal/js/views/library.js";

register("/", home);
register("/saves", saves);
register("/games/:shop/:objectId", game);
register("/library", library);

const TITLE = "My Hydra saves";
const NAV = [
  { route: "/", label: "Overview" },
  { route: "/saves", label: "Saves", within: "/games/" },
  { route: "/library", label: "Library" },
];

const app = document.getElementById("app");
let shell = null;
let stage = null;

/* Why a sign-in link from the admin didn't work: link_sign_in in
   src/portal/session.rs sends people here with the reason. */
const DEAD_LINK = {
  expired: "This link has expired. Ask for a new one, or sign in here.",
  unavailable: "This account can’t sign in here right now. Ask whoever runs this server.",
};
/* The same for someone who is signed in already, maybe as another user. */
const DEAD_LINK_INSIDE = {
  expired: "That link has expired",
  unavailable: "The account of that link can’t sign in right now",
};

async function boot() {
  const reason = new URLSearchParams(location.search).get("link");
  if (location.search) history.replaceState(history.state, "", location.pathname + location.hash);
  try {
    const session = await api.get("/portal/api/session");
    showApp(session);
    if (DEAD_LINK_INSIDE[reason]) toast(`${DEAD_LINK_INSIDE[reason]}. You are still signed in as ${fmt.userName(session.user)}.`, "bad");
  } catch (error) {
    if (error.status === 403) showUnavailable(error.message);
    else showLogin(error.status === 401 ? DEAD_LINK[reason] : error.message);
  } finally {
    app.removeAttribute("aria-busy");
  }
}

function showLogin(message) {
  leave();
  app.replaceChildren(login({ onSuccess: boot, message }));
  app.querySelector("input")?.focus();
}

function showUnavailable(message) {
  leave();
  app.replaceChildren(unavailable({ message, onSignOut: signOut }));
}

function leave() {
  stage?.clear();
  shell = null;
  stage = null;
  document.title = TITLE;
}

async function signOut() {
  await api.post("/portal/api/logout");
  showLogin();
}

function showApp(session) {
  shell = createShell(session);
  stage = createStage({
    host: shell.content,
    frame: shell.root,
    setHeader: shell.setHeader,
    onRoute: (route) => shell.setActive(route.path),
  });
  app.replaceChildren(shell.root);
  start(stage);
}

/** The frame every screen sits in: who and where, and the tabs. */
function createShell({ user, server }) {
  const name = fmt.userName(user);
  const address = server.publicUrl.replace(/^https?:\/\//, "");
  /* The tabs already say it to anyone who can see them. */
  const title = h("h1", { class: "sr" });
  const content = h("main", { class: "page", tabindex: "-1" });
  const links = NAV.map((item) => ({ ...item, node: h("a", { href: `#${item.route}`, text: item.label }) }));

  const header = h(
    "header",
    { class: "top" },
    title,
    h(
      "div",
      { class: "top-in" },
      h(
        "a",
        { class: "brand", href: "#/" },
        mark(),
        twoLines(TITLE, h("span", { class: "mono", text: address }), { title: server.publicUrl }),
      ),
      /* The homepage: its button sets Hydra up to use this server. */
      h(
        "a",
        { class: "btn quiet connect", href: "/", title: "Set up Hydra on another computer to use this server" },
        icon("link-2"),
        h("span", { text: "Connect a launcher" }),
      ),
      h("div", { class: "me", title: name }, avatar(user), h("span", { class: "cut", text: name })),
      themeButton(),
      iconButton("log-out", "Sign out", { onclick: (event) => act(event.currentTarget, signOut) }),
    ),
    h("nav", { class: "tabs", "aria-label": "Your saves" }, ...links.map((link) => link.node)),
  );

  return {
    root: h("div", { class: "portal" }, header, content),
    content,

    setHeader({ title: screen }) {
      title.textContent = screen;
      document.title = screen === "Overview" ? TITLE : `${screen}, ${TITLE}`;
    },

    setActive(path) {
      for (const { route, within, node } of links) {
        if (path === route || (within && path.startsWith(within))) node.setAttribute("aria-current", "page");
        else node.removeAttribute("aria-current");
      }
    },
  };
}

/* A fresh browser is expected to get a 401, and so is a wrong password; only a
   session that ends in the middle of something needs explaining. */
events.addEventListener("unauthorized", () => {
  if (shell) showLogin("Your session ended. Sign in again to carry on.");
});

boot();
