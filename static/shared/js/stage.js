/**
 * The life of a screen.
 *
 * A view is an object with `create(ctx)`, which builds the screen once and
 * returns `{ node, load }`. `load` fetches what the current query asks for and
 * puts it into the nodes that are already there. It runs:
 *
 * - when the screen opens (the previous screen stays up until it is done, so
 *   there is never an empty page in between);
 * - when the query changes (sort, page, filter, tab);
 * - on `ctx.refresh()` and the Reload button.
 *
 * Since the nodes stay, so do the scroll position, the focus, open rows and
 * half-typed input. A view that rebuilt itself here would lose all four.
 */

import { h } from "/assets/shared/js/dom.js";
import { navigate, setQuery } from "/assets/shared/js/router.js";
import { closeOverlays, toast } from "/assets/shared/js/components/ui.js";
import { hideTip } from "/assets/shared/js/components/charts.js";

/* A request faster than this shows no sign of loading: a flicker says less
   than the result a moment later. */
const PATIENCE = 180;

/**
 * @param {object}   config
 * @param {Element}  config.host       where screens go
 * @param {Element}  config.frame      gets `data-busy` while something loads
 * @param {Function} config.setHeader  called with what the screen passed to
 *                                     `ctx.setHeader`, once it is on screen
 * @param {Function} [config.onRoute]  called with each route that opens
 * @param {Function} [config.onChange] called when an action changed the data
 */
export function createStage({ host, frame, setHeader, onRoute, onChange }) {
  let live = null;
  let next = null;
  let closed = false;

  async function open(route) {
    /* Signed out: Back and Forward still move through the old addresses. */
    if (closed) return;
    if (!route.view) return navigate("/", { replace: true });

    next?.abandon();
    const scene = createScene(route);
    next = scene;
    hideTip();
    onRoute?.(route);

    try {
      await scene.load("open");
    } catch (error) {
      if (next !== scene) return;
      if (error.status === 401) return;
      scene.fail(error);
    }
    if (next !== scene) return;

    next = null;
    live?.leave();
    live = scene;
    closeOverlays();
    hideTip();
    scene.header();
    scene.node.classList.add("enter");
    host.replaceChildren(scene.node);
    /* Whatever had the focus is gone. Start the next Tab from the screen, not
       from the top of the document. */
    if (!document.activeElement || document.activeElement === document.body) {
      host.focus({ preventScroll: true });
    }
  }

  async function update(route) {
    /* The query of a screen that is still opening. */
    if (next && next.path === route.path) return openWithPatience(route);
    if (!live || live.path !== route.path) return openWithPatience(route);

    /* The link to what is already here, clicked again: read it again. */
    const same = JSON.stringify(route.query) === JSON.stringify(live.route.query);
    live.route = route;
    return live.reload(same ? "refresh" : "query");
  }

  async function refresh() {
    await live?.reload("refresh");
  }

  function createScene(route) {
    const scene = {
      path: route.path,
      route,
      node: null,
      header() {},
      gone: false,
      failed: false,
    };

    /* The query the screen last finished loading, to tell what changed. */
    let settled = null;
    let controller = null;
    let owed = null;
    const leaving = [];

    const ctx = {
      path: route.path,
      params: route.params,
      get query() {
        return scene.route.query;
      },
      /**
       * Changes the address and reloads what depends on it, in place. Resolves
       * to false if the screen still shows what it did: the request failed, or
       * another screen is on its way and this one no longer counts.
       */
      setQuery(patch) {
        if (live !== scene || next) return Promise.resolve(false);
        const before = location.hash;
        const done = setQuery(patch);
        if (location.hash !== before) return done;
        /* The address is there already. After a failure the rows are not. */
        return scene.failed ? scene.reload("query") : Promise.resolve(false);
      },
      setHeader(header) {
        scene.header = () => setHeader(header);
        if (live === scene) scene.header();
      },
      /** After an action: the data changed, so read it again. */
      refresh() {
        onChange?.();
        return refresh();
      },
      /** For a view that has already put the change on screen: only what is
       *  around it (the sidebar counts) needs reading again. */
      refreshChrome() {
        onChange?.();
      },
      /** Runs when the user goes to another screen. */
      onLeave(callback) {
        leaving.push(callback);
      },
    };

    const title = typeof route.view.title === "function" ? route.view.title(route) : route.view.title;
    ctx.setHeader({ title });

    let view = null;

    scene.load = async (reason) => {
      view ??= route.view.create(ctx);
      scene.node = view.node;

      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;

      /* A sort that arrives during a full reload replaces it, and then owes
         the rest of the screen the reload it interrupted. */
      if (owed !== "refresh") owed = reason;
      const why = settled ? owed : "open";
      const before = settled ?? {};
      const query = scene.route.query;

      await view.load({
        reason: why,
        query,
        signal,
        /** Whether any of these query keys changed, or all of it is due. */
        changed: (...keys) =>
          why !== "query" || keys.some((key) => (before[key] ?? "") !== (query[key] ?? "")),
      });
      if (signal.aborted) throw new DOMException("Superseded", "AbortError");
      settled = query;
      owed = null;
    };

    scene.reload = async (reason) => {
      const waiting = setTimeout(() => {
        frame.dataset.busy = "";
        scene.node.setAttribute("aria-busy", "true");
      }, PATIENCE);
      const mine = {};
      scene.latest = mine;

      try {
        await scene.load(reason);
        scene.failed = false;
      } catch (error) {
        /* The screen keeps what it has. Losing a page full of data to one
           failed request would be the worse outcome. */
        if (error.name !== "AbortError" && error.status !== 401 && !scene.gone) {
          scene.failed = true;
          toast(error.message, "bad");
          return false;
        }
      } finally {
        clearTimeout(waiting);
        if (scene.latest === mine) {
          delete frame.dataset.busy;
          scene.node.removeAttribute("aria-busy");
        }
      }
    };

    scene.fail = (error) => {
      scene.node = h(
        "div",
        { class: "empty" },
        h("b", { text: "This screen didn’t load" }),
        h("p", { text: error.message }),
        h("button", {
          class: "btn",
          text: "Try again",
          onclick: () => openWithPatience(scene.route),
        }),
      );
      /* Nothing in there can take an update: a reload has to open it again. */
      scene.reload = () => openWithPatience(scene.route);
    };

    scene.leave = () => {
      scene.gone = true;
      controller?.abort();
      for (const callback of leaving) callback();
    };
    scene.abandon = scene.leave;

    return scene;
  }

  async function openWithPatience(route) {
    const waiting = setTimeout(() => (frame.dataset.busy = ""), PATIENCE);
    try {
      await open(route);
    } finally {
      clearTimeout(waiting);
      if (!next) delete frame.dataset.busy;
    }
  }

  return {
    onRoute: openWithPatience,
    onQuery: update,
    refresh,
    /** Leaves the current screen without opening another: signed out. */
    clear() {
      closed = true;
      next?.abandon();
      live?.leave();
      next = null;
      live = null;
      closeOverlays({ force: true });
      delete frame.dataset.busy;
      host.replaceChildren();
    },
  };
}
