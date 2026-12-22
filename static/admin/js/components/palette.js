/**
 * Search from anywhere: jump to a screen, a user or a game without knowing
 * where it lives.
 *
 * Results come from the same endpoints the screens use, so anything the panel
 * can show, this can find.
 */

import { h, icon, fill } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api } from "/assets/shared/js/api.js";
import { navigate } from "/assets/shared/js/router.js";
import { openOverlay } from "/assets/shared/js/components/ui.js";
import { NAV } from "./shell.js";

const PLACES = [
  ...NAV.flat().map((item) => ({ group: "Screens", label: item.label, icon: item.icon, to: item.route })),
  { group: "Shortcuts", label: "Cloud saves that never finished uploading", icon: "triangle-alert", to: "/saves?type=cloud&state=pending" },
  { group: "Shortcuts", label: "Largest saves on the server", icon: "save", to: "/saves?sort=size&dir=desc" },
  { group: "Shortcuts", label: "Users by storage used", icon: "users", to: "/users?sort=storage&dir=desc" },
  { group: "Shortcuts", label: "Blocked users", icon: "ban", to: "/users?status=blocked" },
];

let close = null;

export function openPalette() {
  if (close) return;

  const input = h("input", {
    type: "text",
    placeholder: "Search users, games and screens",
    "aria-label": "Search users, games and screens",
    role: "combobox",
    "aria-expanded": "true",
    "aria-controls": "palette-results",
    "aria-autocomplete": "list",
    autocomplete: "off",
    spellcheck: "false",
    autofocus: true,
    oninput: () => {
      clearTimeout(timer);
      turn += 1;
      picked = false;
      failure = null;
      /* What was found so far and still fits stays, so the list doesn't
         collapse on every key. */
      show([...places(), ...hits.filter((hit) => hit.label.toLowerCase().includes(typed().toLowerCase()))], typed().length >= 2);
      timer = setTimeout(search, 160);
    },
    onkeydown: (event) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step && items.length) {
        event.preventDefault();
        picked = true;
        choose((active + step + items.length) % items.length, true);
      } else if (event.key === "Enter" && items[active]) {
        event.preventDefault();
        go(items[active]);
      }
    },
  });
  const results = h("div", { class: "results", id: "palette-results", role: "listbox", "aria-label": "Results" });

  let timer;
  let turn = 0;
  let items = [];
  let options = [];
  let active = 0;
  /* Users and games of the last search, and why there may be more. */
  let hits = [];
  let failure = null;
  /* Whether the arrow keys moved the selection since the last key. */
  let picked = false;
  const typed = () => input.value.trim();

  const go = (item) => {
    close();
    navigate(item.to);
  };

  const choose = (index, scroll = false) => {
    options[active]?.setAttribute("aria-selected", "false");
    active = index;
    options[active]?.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", options[active]?.id ?? "");
    if (scroll) options[active]?.scrollIntoView({ block: "nearest" });
  };

  const show = (next, searching = false) => {
    const chosen = picked ? items[active]?.to : null;
    items = next;
    options = items.map((item, index) =>
      h(
        "div",
        {
          role: "option",
          id: `palette-${index}`,
          "aria-selected": "false",
          onclick: () => go(item),
          onpointermove: () => {
            if (active !== index) choose(index);
          },
        },
        icon(item.icon),
        h("span", { class: "cut", text: item.label }),
        item.sub ? h("span", { class: "sub", text: item.sub }) : null,
      ),
    );

    const nodes = [];
    items.forEach((item, index) => {
      if (item.group !== items[index - 1]?.group) nodes.push(h("div", { class: "group", text: item.group }));
      nodes.push(options[index]);
    });
    if (searching && !nodes.length) nodes.push(h("div", { class: "group", text: "Searching…" }));
    else if (failure && !searching) nodes.push(h("div", { class: "group warn", text: `The search didn’t work: ${failure}` }));
    else if (!nodes.length) nodes.push(h("div", { class: "group", text: `Nothing found for “${typed()}”` }));
    fill(results, ...nodes);
    active = 0;
    const again = chosen ? items.findIndex((item) => item.to === chosen) : -1;
    choose(Math.max(0, again), again > 0);
  };

  const places = () => {
    const text = typed().toLowerCase();
    return PLACES.filter((place) => place.label.toLowerCase().includes(text));
  };

  const search = async () => {
    const mine = ++turn;
    const text = typed();
    failure = null;
    if (text.length < 2) {
      hits = [];
      return show(places());
    }

    let wrong = null;
    const find = (path) =>
      api.get(path, { q: text, perPage: 5 }).catch((error) => {
        wrong = error.message;
        return { rows: [] };
      });
    const [users, games] = await Promise.all([find("/admin/api/users"), find("/admin/api/games")]);
    /* A slower earlier query must never overwrite a newer one's results. */
    if (mine !== turn) return;
    failure = wrong;

    hits = [
      ...users.rows.map((user) => ({
        group: "Users",
        label: fmt.userName(user),
        sub: fmt.bytes(user.usedBytes),
        icon: "user",
        to: fmt.userPath(user),
      })),
      ...games.rows.map((entry) => ({
        group: "Games",
        label: fmt.gameName(entry.game),
        sub: fmt.bytes(entry.bytes),
        icon: "gamepad-2",
        to: fmt.gamePath(entry.game),
      })),
    ];
    show([...places(), ...hits]);
  };

  show(places());
  close = openOverlay(
    "palette",
    "Search",
    [h("div", { class: "query" }, icon("search"), input, h("kbd", { text: "Esc" })), results],
    {
      keep: true,
      onClose: () => {
        clearTimeout(timer);
        turn += 1;
        close = null;
      },
    },
  );
}
