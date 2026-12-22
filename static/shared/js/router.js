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
 *
 * Every history entry carries its number and the scroll position it was left
 * at. The number is what makes it possible to go back to the entry of a screen
 * that turned out to stay.
 */

const routes = [];
let handlers = { onRoute: async () => {}, onQuery: async () => {}, mayLeave: () => null };

/** What `onRoute` resolves to when the screen was there all along, so its
 *  scroll position is right as it is. */
export const KEPT = Symbol("kept");

/* What the screen currently shows, so a history event can tell which of the
   two kinds of change it is, and the number of its history entry. */
let shown = { path: null, hash: null, at: 0 };
/* The number of the entry the browser is on. Another one than `shown.at` while
   a question about unsaved edits is open. */
let here = 0;
let turn = 0;
/* An entry that has no number yet gets the time, which is far from every number
   its neighbours can have: whether it lies ahead or behind isn't known. Closer
   than this, two numbers tell how many steps apart they are. */
const FAR = 200;
/* While this is set, the scroll position isn't the current entry's own. */
let moving = false;
/* Where each entry was scrolled to, by number. The entry itself is written a
   moment after the scrolling ends, which is too late for a quick Back. */
const places = new Map();
/* The open question, and whether the way back after it is still under way. */
let asking = null;
let returning = false;

const pathOf = (hash) => hash.replace(/^#/, "").split("?")[0] || "/";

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
    if (hash === location.hash || replace) history.replaceState({ at: here, y: 0 }, "", hash);
    else {
      remember();
      here += 1;
      history.pushState({ at: here, y: 0 }, "", hash);
    }
    places.delete(here);
    return dispatch(0);
  });
}

/**
 * Goes on with `go`, after the question about unsaved edits if there is one:
 * `handlers.mayLeave` returns null, or a promise of the answer. Without a
 * question `go` runs right away.
 */
function leaving(hash, go) {
  if (asking) return Promise.resolve();
  const question = new AbortController();
  const answer = pathOf(hash) === shown.path ? null : handlers.mayLeave(pathOf(hash), question.signal);
  if (!answer) return go();

  asking = question;
  return answer.then((sure) => {
    asking = null;
    return sure ? go() : stay();
  });
}

/** Puts the address back after a question that was answered with staying. */
function stay() {
  const steps = shown.at - here;
  returning = steps !== 0 && Math.abs(steps) < FAR;
  if (returning) history.go(steps);
  else if (steps) {
    here += 1;
    history.pushState({ at: here, y: scrollY }, "", shown.hash);
    shown.at = here;
  }
}

/**
 * Changes the query of the current screen in place.
 *
 * No history entry (Back means "the previous screen", not "undo that sort"),
 * no hashchange event, no scrolling. `null` and "" remove a key.
 */
export function setQuery(patch) {
  /* Under a question after Back the address isn't this screen's. */
  if (here !== shown.at) return Promise.resolve();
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
  shown = { path: route.path, hash: location.hash, at: here };

  /* Until the next screen is up, the old one's scrolling must not be written
     onto the new entry. */
  moving = y !== null;
  let result;
  try {
    result = await (samePath ? handlers.onQuery(route) : handlers.onRoute(route));
    return result;
  } finally {
    if (token === turn) {
      moving = false;
      if (result === KEPT) remember();
      else if (y !== null) scrollTo(0, y);
    }
  }
}

/* The scroll position lives on the history entry itself, so it follows the
   entry through Back, Forward and a reload of the page. */
function remember() {
  if (note()) history.replaceState({ ...history.state, y: scrollY }, "");
}

/** Notes the scroll position, if it is the current entry's own. */
function note() {
  const own = !moving && here === shown.at;
  if (own) places.set(here, scrollY);
  return own;
}

const place = () => places.get(here) ?? history.state?.y ?? 0;

/** Notes which entry the browser is on, and numbers one that isn't yet: the
 *  first of all, an address typed by hand, or one from before the numbers. */
function arrive() {
  const { at } = history.state ?? {};
  here = at ?? Date.now();
  if (at === undefined) history.replaceState({ ...history.state, at: here }, "");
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
  if (!listening) listen();
  arrive();
  shown = { path: null, hash: null, at: here };
  return dispatch(place());
}

function listen() {
  listening = true;
  history.scrollRestoration = "manual";

  let timer;
  addEventListener(
    "scroll",
    () => {
      note();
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
    arrive();
    const back = pathOf(location.hash) === shown.path;
    if (back) returning = false;
    if (asking && back) {
      /* On the screen in question again: there is nothing left to ask. */
      shown.at = here;
      asking.abort();
    }
    if (location.hash === shown.hash) {
      shown.at = here;
      return;
    }
    /* Another step came in between on the way back to the screen that stays. */
    if (returning) return stay();
    const go = () => dispatch(place());
    if (back) go();
    else leaving(location.hash || "#/", go);
  };
  addEventListener("popstate", follow);
  addEventListener("hashchange", follow);
}
