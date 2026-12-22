/**
 * Souvenirs players reported.
 *
 * One entry per picture, however many people reported it, because the decision
 * is about the picture: dismiss the reports, hide it from its owner's profile,
 * or delete it. The picture and everything said about it are already on
 * screen, so deciding takes one press.
 *
 * What was just decided stays where it is, with a way back, and leaves with
 * the next reload. Taking it out at once would move every other picture under
 * the pointer.
 */

import { h, fill, icon } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api } from "/assets/shared/js/api.js";
import { act, ago, button, confirm, empty, gameCell, more, segmented, trouble, userCell } from "/assets/shared/js/components/ui.js";
import { toolbar } from "/assets/shared/js/components/table.js";

const STEP = 10;
const LARGEST_PAGE = 200;
const TOP_BAR = 64;

/* How wide the pictures are for their height, by souvenir. A list whose frames
   change once the pictures arrive can't return to where it was left. */
const RATIO_STORE = "hydra.report-ratios";
let ratios = {};
try {
  ratios = JSON.parse(sessionStorage.getItem(RATIO_STORE)) ?? {};
} catch {
  /* nothing was stored */
}

function keepRatio(id, ratio) {
  ratios[id] = ratio;
  try {
    sessionStorage.setItem(RATIO_STORE, JSON.stringify(ratios));
  } catch {
    /* private mode: it lasts until the page is closed */
  }
}

const REASONS = {
  hate: "Hate",
  sexual_content: "Sexual content",
  violence: "Violence",
  spam: "Spam",
  other: "Other",
};

const OUTCOMES = { dismissed: "Dismissed", hidden: "Hidden", removed: "Deleted" };

/** What each decision says when it is done, and does to the picture. */
const DECISIONS = {
  dismiss: { done: "Reports dismissed", change: {} },
  hide: { done: "Picture hidden from the profile", change: { visibility: "PRIVATE" } },
  delete: { done: "Picture deleted", change: { present: false, url: null } },
  reopen: { done: "Reports reopened", change: {} },
};

const NOTHING = {
  open: ["No reports waiting", "When a player reports a souvenir on someone’s profile, it shows up here."],
  resolved: ["Nothing decided yet", "Reports you dismiss, hide or delete move here."],
  all: ["No reports yet", "When a player reports a souvenir on someone’s profile, it shows up here."],
};

const pathOf = (id) => `/admin/api/reports/${encodeURIComponent(id)}`;

export default {
  title: "Reports",

  create(ctx) {
    const filter = segmented({
      label: "Which reports",
      value: ctx.query.status ?? "open",
      options: [
        { label: "Open", value: "open" },
        { label: "Resolved", value: "resolved" },
        { label: "All", value: "all" },
      ],
      onChange: (value) => ctx.setQuery({ status: value === "open" ? null : value, show: null }),
    });
    const waiting = h("span", { class: "small dim", role: "status" });
    const history = more("Report history", "/events?kind=souvenir.reported");
    history.classList.add("push");

    const list = h("ul", { class: "reported" });
    const nothing = h("div");
    const rest = h("span", { class: "small faint" });
    const showMore = button("", {
      onclick: () => {
        const matching = [...cards.values()].filter(({ data }) => matches(data, ctx.query.status)).length;
        return ctx.setQuery({ show: matching + STEP });
      },
    });
    const foot = h("div", { class: "row" }, showMore, rest);

    /* What is on screen, in its order, by the picture's id. */
    let cards = new Map();
    let openTotal = 0;

    const showWaiting = () => {
      waiting.textContent = openTotal ? `${fmt.plural(openTotal, "picture")} waiting for a decision` : "Nothing waiting for a decision";
    };

    async function decide(card, action, control) {
      const { done, change } = DECISIONS[action];
      const { ok, value, error } = await act(control, () => api.post(`${pathOf(card.data.souvenirId)}/resolve`, { action }), { done });
      if (!ok) {
        /* Its owner deleted it since: what is left is to dismiss the reports. */
        if (error?.status === 404) card.change(DECISIONS.delete.change);
        return;
      }

      const { status } = value;
      openTotal += Number(status === "open") - Number(card.data.status === "open");
      showWaiting();
      card.change({
        ...change,
        status,
        resolvedAt: status === "open" ? null : new Date().toISOString(),
      });
      ctx.refreshChrome();
    }

    return {
      node: h(
        "div",
        {},
        toolbar(filter.node, waiting, history),
        h("p", {
          class: "about",
          text: "Dismiss leaves the picture as it is. Hide makes it private, until its owner makes it public again. Delete removes it for good.",
        }),
        list,
        nothing,
        foot,
      ),

      async load({ query, signal, reason, changed }) {
        const status = query.status ?? "open";
        filter.set(status);

        const asked = performance.now();
        const wanted = Math.max(STEP, Math.floor(Number(query.show)) || 0);
        const pages = await Promise.all(
          Array.from({ length: Math.ceil(wanted / LARGEST_PAGE) }, (_, index) =>
            api.get("/admin/api/reports", { status, page: index + 1, perPage: Math.min(wanted, LARGEST_PAGE) }, { signal }),
          ),
        );
        const rows = pages.flatMap((page) => page.rows).slice(0, wanted);
        const { total } = pages[0];

        /* The list has no reporters in it. */
        const stale = rows.filter((row) => cards.get(row.souvenirId)?.source !== JSON.stringify(row));
        const details = await Promise.all(stale.map((row) => api.get(pathOf(row.souvenirId), null, { signal })));

        /* An answer that was on its way while something was decided is older
           than what is on screen. */
        const decidedMeanwhile = [...cards.values()].some((card) => card.changedAt > asked);
        stale.forEach((row, index) => {
          const card = cards.get(row.souvenirId) ?? createCard(decide);
          if (card.changedAt > asked) return;
          card.update(details[index], JSON.stringify(row));
          cards.set(row.souvenirId, card);
        });

        /* "Show more" adds to the end and moves nothing that is there. */
        const before = [...list.children];
        const growing = !changed("status") || decidedMeanwhile;
        const kept = growing ? before.map((node) => node.dataset.id) : [];
        const order = [...new Set([...kept, ...rows.map((row) => row.souvenirId)])];
        cards = new Map(order.map((id) => [id, cards.get(id)]));
        const nodes = [...cards.values()].map((card) => card.node);
        const pressed = document.activeElement === showMore;
        /* What was decided leaves; the picture being looked at stays put. */
        const watched = reason === "refresh" ? nodes.find((node) => node.isConnected && node.getBoundingClientRect().bottom > TOP_BAR) : null;
        const top = watched?.getBoundingClientRect().top;
        arrange(list, nodes);
        if (watched) scrollBy(0, watched.getBoundingClientRect().top - top);
        if (pressed) nodes.find((node) => !before.includes(node))?.querySelector("a, button")?.focus({ preventScroll: true });

        fill(nothing, cards.size ? null : empty(...(NOTHING[status] ?? NOTHING.open)));
        const left = total - rows.length;
        foot.hidden = left <= 0;
        rest.textContent = `${fmt.number(left)} not shown yet`;
        showMore.querySelector(".label-text").textContent = `Show ${Math.min(STEP, left)} more`;
        openTotal = decidedMeanwhile ? openTotal : pages[0].openTotal;
        showWaiting();
      },
    };
  },
};

const matches = (data, status = "open") => status === "all" || (data.status === "open") === (status === "open");

/**
 * One picture. The nodes stay for as long as it is listed, so the picture
 * doesn't load again when its reports change.
 *
 * `update` shows what the server says; `change` puts a decision on screen
 * without giving up any of the room the picture had.
 */
function createCard(decide) {
  const picture = h("div", { class: "picture" });
  const about = h("div", { class: "about-it" });
  const said = h("div", { class: "said" });
  const state = h("p", { class: "hint" });
  const buttons = h("div", { class: "row wrap" });
  const node = h("li", {}, picture, h("div", { class: "case" }, about, said, h("div", { class: "verdict" }, state, buttons)));

  const card = {
    node,
    data: null,
    source: null,
    changedAt: 0,

    update(data, source) {
      card.source = source;
      node.classList.remove("decided");
      node.dataset.id = data.souvenirId;
      picture.classList.toggle("none", !data.present);
      picture.style.aspectRatio = (data.present && ratios[data.souvenirId]) || "";
      fill(
        about,
        userCell(data.owner),
        data.game.objectId ? gameCell(data.game, { sub: data.achievementName ? `Achievement ${data.achievementName}` : undefined }) : null,
      );
      fill(said, h("h2", { text: fmt.plural(data.reportCount, "report") }), h("ul", {}, ...data.reports.map((report) => complaint(report, data))));
      show(data);
    },

    change(patch) {
      card.source = null;
      card.changedAt = performance.now();
      show({ ...card.data, ...patch });
      node.classList.toggle("decided", card.data.status !== "open");
    },
  };

  /* Most are 16:9, which the frame already is. A wider one gives back what it
     doesn't use; a taller one stays inside it. */
  const fit = (image) => {
    const ratio = Math.max(16 / 9, image.naturalWidth / image.naturalHeight);
    picture.style.aspectRatio = ratio;
    keepRatio(card.data.souvenirId, ratio);
  };

  function show(data) {
    const { url } = card.data ?? {};
    const focused = buttons.contains(document.activeElement);
    card.data = data;

    if (!picture.childElementCount || url !== data.url) fill(picture, pictureOf(data, fit));
    fill(state, ...standing(data));
    fill(buttons, ...choices(card, decide));
    if (focused) buttons.querySelector("button")?.focus({ preventScroll: true });
  }

  return card;
}

/** Whole, never cropped: what was reported can be at the edge. */
function pictureOf(data, onLoad) {
  const without = (text) => h("div", { class: "blank" }, icon("image"), text);
  if (!data.present || !data.url) return without("This picture no longer exists");

  const name = `Souvenir of ${fmt.userName(data.owner)}`;
  const image = h("img", { src: data.url, alt: name, loading: "lazy", decoding: "async" });
  const link = h("a", { href: data.url, target: "_blank", rel: "noreferrer", title: "Open the full picture" }, image);
  image.addEventListener("load", () => onLoad(image));
  image.addEventListener("error", () => {
    const focused = document.activeElement === link;
    const card = link.closest("li");
    link.replaceWith(without("The picture didn’t load. Its file may be missing from disk."));
    if (focused) card?.querySelector("a, button")?.focus({ preventScroll: true });
  });
  return link;
}

/** One person's report, in their words. */
function complaint(report, { status }) {
  const earlier = status === "open" && report.status !== "open";
  return h(
    "li",
    {},
    h("div", { class: "row" }, h("b", { text: REASONS[report.reason] ?? fmt.label(report.reason) }), h("span", { class: "push small faint" }, ago(report.createdAt))),
    report.description ? h("p", { text: report.description }) : null,
    h(
      "p",
      { class: "small faint" },
      "From ",
      h("a", { class: "link", href: `#${fmt.userPath(report.reporter)}`, text: fmt.userName(report.reporter) }),
      earlier ? `, already ${OUTCOMES[report.status]?.toLowerCase() ?? "decided"}` : null,
    ),
  );
}

/** What was decided, and who can see the picture now. */
function standing(data) {
  const hidden = data.visibility === "PRIVATE";
  const outcome = OUTCOMES[data.status];
  const when = outcome ? [outcome, data.resolvedAt ? [" ", ago(data.resolvedAt)] : null] : null;

  if (!data.present) return [when ?? "Only the reports are left"];
  if (data.status === "hidden" && !hidden) return [trouble("Hidden, but its owner made it public again")];
  if (when) return [when, hidden ? ", only its owner can see it" : ", still on the profile"];
  return [hidden ? "Private already, only its owner can see it" : "Public on the profile"];
}

function choices(card, decide) {
  const { data } = card;
  const choice = (label, action, title, kind) =>
    button(label, { kind, title, act: action, onclick: (event) => decide(card, action, event.currentTarget) });

  if (data.status !== "open") return [choice("Reopen", "reopen", "Puts the reports back under Open. The picture stays as it is now.")];

  return [
    choice("Dismiss", "dismiss", "Nothing wrong with it: the picture stays as it is"),
    data.present && data.visibility !== "PRIVATE" ? choice("Hide", "hide", "Makes the picture private, so it leaves the profile") : null,
    data.present
      ? button("Delete", {
          kind: "danger",
          act: "delete",
          title: "Removes the picture from the profile and from disk",
          onclick: async (event) => {
            const control = event.currentTarget;
            const sure = await confirm({
              title: "Delete this picture?",
              body: `It is removed from ${fmt.userName(data.owner)}’s profile and from disk, and can’t be brought back. The reports are kept.`,
              confirmLabel: "Delete picture",
              danger: true,
            });
            if (sure) await decide(card, "delete", control);
          },
        })
      : null,
  ];
}

/** Puts the nodes in this order, touching only what is out of place: a node
 *  that is taken out and put back loses its focus. */
function arrange(host, nodes) {
  for (const node of [...host.children]) if (!nodes.includes(node)) node.remove();
  let at = host.firstElementChild;
  for (const node of nodes) {
    if (node === at) at = at.nextElementSibling;
    else host.insertBefore(node, at);
  }
}
