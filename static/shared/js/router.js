/**
 * Hash routing.
 *
 * The panel lives at one URL the server already serves, so every screen is a
 * fragment: no server-side rewrite rules, and a pasted link like
 * `#/saves?type=cloud&state=pending` still lands where it should.
 *
 * Two kinds of change are kept apart, because they mean different things to
 * whoever is looking at the page:
 *
 * - The path changed: a different screen. It opens at the top, or where it was
 *   left when it is reached with Back.
 * - Only the query changed (a sort, a page, a filter, a tab): the same screen
 *   showing something else. Nothing moves and nothing is rebuilt; the screen
 *   is told, and updates what the query is about.
 */

const routes = [];
let handlers = { onRoute: async () => {}, onQuery: async () => {}, mayLeave: () => null };

/* What the screen currently shows, so a history event can tell which of the
   two kinds of change it is. */
let shown = { path: null, hash: null };
let turn = 0;
let moving = false;
let asking = false;

/** register("/users/:id", view): `:name` segments become params. */
export function register(pattern, view) {
  const keys = [];
  const source = pattern
    .split("/")
    .map((segment) => {
      if (!segment.startsWith(":")) return segment;
      keys.push(segment.slice(1));
      return "([^/]+)";
    })
    .join("/");

  routes.push({ pattern: new RegExp(`^${source}$`), keys, view });
}

export function current() {
  const raw = location.hash.replace(/^#/, "") || "/";
  const [path, search = ""] = raw.split("?");
  const query = Object.fromEntries(new URLSearchParams(search));

  for (const route of routes) {
    const match = route.pattern.exec(path);
    if (!match) continue;
    try {
      const params = Object.fromEntries(
        route.keys.map((key, index) => [key, decodeURIComponent(match[index + 1])]),
      );
      return { path, query, params, view: route.view };
    } catch (_) {
      /* A mangled escape in a hand-edited link: no such screen. */
      break;
    }
  }

  return { path, query, params: {}, view: null };
}

/** Opens a screen. Adds a history entry unless `replace` is set. */
export function navigate(to, { replace = false } = {}) {
  const hash = to.startsWith("#") ? to : `#${to}`;
  return leaving(hash, () => {
    if (hash === location.hash || replace) history.replaceState({ y: 0 }, "", hash);
    else {
      remember();
      history.pushState({ y: 0 }, "", hash);
    }
    return dispatch(0);
  });
}

/**
 * Goes on with `go`, after the question about unsaved edits if there is one:
 * `handlers.mayLeave` returns null, or a promise of the answer. `stay` runs
 * when they are to be kept. Without a question `go` runs right away.
 */
function leaving(hash, go, stay) {
  if (asking) return Promise.resolve();
  const samePath = hash.replace(/^#/, "").split("?")[0] === shown.path;
  const answer = samePath ? null : handlers.mayLeave();
  if (!answer) return go();

  /* After Back the address is the next screen's already. The scroll position
     of this one doesn't belong on that entry. */
  asking = true;
  moving = true;
  return answer.then((sure) => {
    asking = false;
    moving = false;
    return sure ? go() : stay?.();
  });
}

/**
 * Changes the query of the current screen in place.
 *
 * No history entry (Back means "the previous screen", not "undo that sort"),
 * no hashchange event, no scrolling. `null` and "" remove a key.
 */
export function setQuery(patch) {
  const { path, query } = current();
  const next = { ...query, ...patch };
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined || value === null || value === "") delete next[key];
  }
  const search = new URLSearchParams(next).toString();
  const hash = search ? `#${path}?${search}` : `#${path}`;
  if (hash === location.hash) return Promise.resolve();

  history.replaceState(history.state, "", hash);
  return dispatch(null);
}

/** Tells the app about the address, then puts the scroll position back. */
async function dispatch(y) {
  const route = current();
  const token = ++turn;
  const samePath = shown.path === route.path;
  shown = { path: route.path, hash: location.hash };

  /* Until the next screen is up, the old one's scrolling must not be written
     onto the new entry. */
  moving = y !== null;
  try {
    return await (samePath ? handlers.onQuery(route) : handlers.onRoute(route));
  } finally {
    if (token === turn) {
      moving = false;
      if (y !== null) scrollTo(0, y);
    }
  }
}

/* The scroll position lives on the history entry itself, so it follows the
   entry through Back, Forward and a reload of the page. */
function remember() {
  if (!moving) history.replaceState({ ...history.state, y: scrollY }, "");
}

let listening = false;

/**
 * Starts routing, or starts it over after signing in again.
 *
 * `onRoute` and `onQuery` get the route and return a promise that settles once
 * the screen shows it; the scroll position is applied after that. `mayLeave`
 * is asked before the path changes.
 */
export function start({ onRoute, onQuery, mayLeave }) {
  handlers = { onRoute, onQuery, mayLeave };
  shown = { path: null, hash: null };
  if (!listening) listen();
  return dispatch(history.state?.y ?? 0);
}

function listen() {
  listening = true;
  history.scrollRestoration = "manual";

  let timer;
  addEventListener(
    "scroll",
    () => {
      clearTimeout(timer);
      timer = setTimeout(remember, 150);
    },
    { passive: true },
  );

  /* Links are plain `<a href="#/…">`, so they can be copied and opened in a
     new tab. An ordinary click is ours: the browser would jump to the top
     before the next screen is ready. */
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a[href^="#/"]');
    if (!link || link.target) return;
    event.preventDefault();
    navigate(link.getAttribute("href"));
  });

  /* Back, Forward and a hand-edited address. Browsers differ in which of the
     two events they send for the last one. */
  const follow = () => {
    if (location.hash === shown.hash) return;
    const { hash } = shown;
    leaving(
      location.hash || "#/",
      () => dispatch(history.state?.y ?? 0),
      () => history.pushState({ y: scrollY }, "", hash),
    );
  };
  addEventListener("popstate", follow);
  addEventListener("hashchange", follow);
}
