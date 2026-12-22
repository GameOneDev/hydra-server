/**
 * The one table every listing uses, and the controls that go above it.
 *
 * A table is made once and then given rows. Sorting, paging and filtering go
 * back to the caller so the server does them (a page of 25 sorted here is not
 * a sort of 4000), and the answer is put into the same table: the header, the
 * pager and the toolbar are never replaced, so neither the scroll position nor
 * the focus has a reason to move.
 */

import { h, icon, whenPlaced } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { button, empty as emptyState } from "./ui.js";

/**
 * @typedef  {object}   Column
 * @property {string}   key
 * @property {string}   label
 * @property {Function} render      (row, { toggle }) => Node | string | null
 * @property {number}   [width]     in px; a column without one shares the rest
 * @property {number}   [min]       least px for a column without a width (180)
 * @property {number}   [tight]     the same on a phone (a column without a
 *                                  width makes do with 140 there)
 * @property {boolean}  [num]       right-aligned
 * @property {boolean}  [sortable]
 * @property {number}   [drop]      on a narrow screen, the highest goes first;
 *                                  a column without it always stays. See
 *                                  `fold` for what it leaves behind
 * @property {string}   [className] "actions" for the buttons at the end
 *
 * @param {object}   config
 * @param {Column[]} config.columns
 * @param {string}   config.label    what the rows are, for screen readers
 * @param {Function} [config.key]    (row) => string, `row.id` by default
 * @param {Function} [config.onSort] (key, dir) => Promise, which resolves to
 *                                   false if no new rows came of it
 * @param {Function} [config.onPage] (page) => Promise, the same
 * @param {Function} [config.onRow]  (row) => void, for a click on the row
 * @param {object}   [config.expand] `{ can(row), load(row), label, inline }`:
 *                                   a detail row under this one. The button for
 *                                   it gets a leading column, or with `inline`
 *                                   goes where a column calls `toggle(icon)`.
 * @param {Function} [config.rowClass] (row) => string
 * @param {Node|Function} [config.empty] shown instead of a table with no rows
 * @param {boolean}  [config.compact]
 * @param {boolean}  [config.fit]    false: scroll sideways, never drop columns
 *
 * @returns {{ node, update, setColumns, busy }}
 *   `setColumns(columns, { fit })` replaces them.
 *   `update({ rows, sort, dir, page })`: `page` is the server's envelope
 *   (`page`, `perPage`, `total`, `pageCount`).
 */
export function createTable(config) {
  const { label, key = (row) => row.id, onSort, onPage, onRow, expand, compact } = config;

  let columns = config.columns;
  let fit = config.fit ?? true;
  let state = { rows: [], sort: null, dir: "desc", page: null };
  /* The order and page last clicked, ahead of `state` until its rows are
     there, so a second click counts from the first. */
  let sorted = state;
  let clicks = 0;
  /* Drawn rows by key. A row whose data didn't change keeps its nodes, and an
     open one keeps its detail. */
  let drawn = new Map();

  /* `inline`: a column of the caller's places the button. */
  const ownToggle = Boolean(expand && !expand.inline);
  const group = h("colgroup", {});
  const head = h("tr", {});
  const body = h("tbody", {});
  const table = h("table", { "aria-label": label }, group, h("thead", {}, head), body);
  const wrap = h("div", { class: `table${compact ? " compact" : ""}` }, table);
  const nothing = h("div", { hidden: true });
  const pager = onPage ? createPager((page) => ask(() => onPage(page))) : null;
  const order = onSort ? sortPicker(sortBy) : null;
  const node = h("div", {}, order?.node, wrap, nothing, pager?.node);

  /** Dims the rows and waits for others. If none come, what the header and the
   *  pager say goes back to what the rows are. */
  async function ask(request) {
    const mine = (clicks += 1);
    wrap.setAttribute("data-busy", "");
    if ((await request()) !== false || mine !== clicks) return;
    wrap.removeAttribute("data-busy");
    showSort(state.sort, state.dir);
    pager?.update(state.page);
  }

  const all = () => (ownToggle ? [TOGGLE, ...columns] : columns);

  // ---- header

  const heads = new Map();
  function drawHead() {
    heads.clear();
    group.replaceChildren();
    head.replaceChildren();
    for (const column of all()) {
      group.append(h("col", { style: column.width ? { width: `${least(column)}px` } : null }));
      const sortable = column.sortable && onSort;
      const cell = h(
        "th",
        { scope: "col", class: [column.num ? "num" : "", column.className ?? ""].join(" ").trim() || null },
        sortable
          ? h(
              "button",
              { type: "button", onclick: () => sortBy(column.key) },
              column.label,
              h("span", { class: "both" }, icon("chevrons-up-down", 12)),
              h("span", { class: "dir" }, icon("arrow-down", 12)),
            )
          : column.label || h("span", { class: "sr", text: column.title ?? "Actions" }),
      );
      heads.set(column.key, cell);
      head.append(cell);
    }
  }

  function sortBy(column, dir = sorted.sort === column && sorted.dir === "desc" ? "asc" : "desc") {
    /* The arrow answers the click; the rows follow. */
    showSort(column, dir);
    ask(() => onSort(column, dir));
  }

  function showSort(sort, dir) {
    sorted = { sort, dir };
    order?.show(sort, dir);
    for (const [name, cell] of heads) {
      if (name === sort) cell.setAttribute("aria-sort", dir === "asc" ? "ascending" : "descending");
      else cell.removeAttribute("aria-sort");
    }
  }

  // ---- rows

  function drawRow(row) {
    const id = String(key(row));
    const entry = { row, data: JSON.stringify(row), detail: null, open: false, loaded: false, toggles: [] };
    const can = expand && (!expand.can || expand.can(row));

    const flip = async () => {
      entry.open = !entry.open;
      entry.tr.classList.toggle("open", entry.open);
      for (const toggle of entry.toggles) toggle.setAttribute("aria-expanded", String(entry.open));
      if (!entry.open) {
        entry.detail?.remove();
        return;
      }

      const insert = () => {
        if (entry.open && entry.tr.isConnected) entry.tr.after(entry.detail);
      };
      if (!entry.detail) addDetail(entry, h("td", {}));
      if (entry.loaded) return insert();

      /* Something to look at if it takes a while, nothing if it doesn't. */
      const waiting = setTimeout(() => {
        entry.cell.replaceChildren(h("span", { class: "faint small", text: "Loading…" }));
        insert();
      }, 200);
      await entry.fill();
      clearTimeout(waiting);
      insert();
    };

    const toggle = (name = "chevron-right") => {
      if (!can) return null;
      const control = h(
        "button",
        {
          type: "button",
          class: "icon-btn small",
          "aria-expanded": "false",
          "aria-label": expand.label ?? "Details",
          title: expand.label ?? "Details",
          dataset: { act: "expand" },
          onclick: flip,
        },
        icon(name),
      );
      entry.toggles.push(control);
      return control;
    };

    const interactive = Boolean(onRow || can);
    entry.tr = h(
      "tr",
      {
        class: [interactive ? "row-link" : "", config.rowClass?.(row) ?? ""].join(" ").trim() || null,
        dataset: { key: id },
        onclick: interactive
          ? (event) => {
              /* Controls inside a row own their clicks, and selecting text to
                 copy it is not a click. */
              if (event.target.closest("button, a, input, select, label")) return;
              if (!getSelection().isCollapsed) return;
              if (onRow) onRow(row);
              else flip();
            }
          : null,
      },
      ...all().map((column) => {
        const content = column === TOGGLE ? toggle() : column.render(row, { toggle });
        return h(
          "td",
          { class: [column.num ? "num" : "", column.className ?? ""].join(" ").trim() || null },
          column.className === "actions" ? h("div", {}, content) : content,
        );
      }),
    );
    return entry;
  }

  /** The row under an open one. A failed load is tried again next time. */
  function addDetail(entry, cell) {
    cell.colSpan = shown().length;
    entry.cell = cell;
    entry.detail = h("tr", { class: "detail" }, cell);
    entry.fill = async () => {
      let content;
      try {
        content = await expand.load(entry.row);
        entry.loaded = true;
      } catch (error) {
        content = h("span", { class: "bad small", text: error.message });
      }
      const focused = cell.contains(document.activeElement);
      cell.replaceChildren(content);
      if (focused) (cell.querySelector("button, a") ?? entry.toggles[0])?.focus({ preventScroll: true });
    };
  }

  function drawBody() {
    const focus = rememberFocus();
    const previous = drawn;
    drawn = new Map();

    const nodes = [];
    for (const row of state.rows) {
      const id = String(key(row));
      const old = previous.get(id);
      const entry = old && old.data === JSON.stringify(row) ? old : drawRow(row);

      if (old && entry !== old && old.open && entry.toggles.length) {
        /* The row changed under an open detail: keep it open, with what it
           showed, and read it again. */
        entry.open = true;
        entry.tr.classList.add("open");
        for (const toggle of entry.toggles) toggle.setAttribute("aria-expanded", "true");
        addDetail(entry, old.cell ?? h("td", {}));
        entry.fill();
      }

      drawn.set(id, entry);
      nodes.push(entry.tr);
      if (entry.open && entry.detail) nodes.push(entry.detail);
    }

    /* Each row is put in its place while the old ones are still there. Emptying
       the table first would make the page shorter for a moment, and with that
       go the scroll position. */
    let at = body.firstChild;
    for (const node of nodes) {
      if (node === at) at = at.nextSibling;
      else body.insertBefore(node, at);
    }
    while (at) {
      const left = at;
      at = at.nextSibling;
      left.remove();
    }
    applyFit();
    restoreFocus(focus);
  }

  /* A redrawn row takes the focused button with it. Put the focus on the same
     button of the same row, or of the row that took its place. */
  function rememberFocus() {
    const active = document.activeElement;
    if (!active || !body.contains(active)) return null;
    /* What an open row shows can hold a table of its own. */
    const holder = [...body.children].find((candidate) => candidate.contains(active));
    const inside = holder.classList.contains("detail");
    const row = inside ? holder.previousElementSibling : holder;
    const rows = [...body.querySelectorAll(":scope > tr[data-key]")];
    return { active, key: row.dataset.key, index: rows.indexOf(row), act: inside ? "expand" : active.dataset.act };
  }

  function restoreFocus(focus) {
    if (!focus || body.contains(focus.active)) {
      /* Moving a node in the document drops its focus even if it survives. */
      if (focus && document.activeElement !== focus.active) focus.active.focus({ preventScroll: true });
      return;
    }
    const rows = [...body.querySelectorAll(":scope > tr[data-key]")];
    const row = rows.find((candidate) => candidate.dataset.key === focus.key) ?? rows[Math.min(focus.index, rows.length - 1)];
    const target =
      (focus.act && row?.querySelector(`[data-act="${CSS.escape(focus.act)}"]`)) ?? row?.querySelector("button, a");
    target?.focus({ preventScroll: true });
  }

  // ---- fitting a narrow screen

  let hidden = new Set();
  let tight = false;
  function measure() {
    const room = wrap.clientWidth - 24;
    if (room <= 0) return;
    wrap.classList.toggle("crowded", squeeze(room));
  }

  /** Decides on the columns for `room` px. Returns whether what is left for
   *  the column that takes the rest is too little for a picture and a name. */
  function squeeze(room) {
    /* What never drops has to fit too. */
    const fixed = all().filter((column) => !column.drop);
    const small = room < TIGHT || (fit && fixed.reduce((sum, column) => sum + full(column), 0) > room);
    if (tight !== small) {
      tight = small;
      wrap.classList.toggle("tight", tight);
      all().forEach((column, index) => {
        if (column.width) group.children[index].style.width = `${least(column)}px`;
      });
    }
    if (!fit) {
      table.style.minWidth = `${needed(all())}px`;
      return false;
    }
    const keep = [...all()];
    const candidates = keep.filter((column) => column.drop).sort((a, b) => b.drop - a.drop);
    /* The column that takes the rest gets the width it wants for as long as
       others can go. Only then does it make do with its least. */
    const wanted = () => keep.reduce((sum, column) => sum + (column.width ? least(column) : full(column)), 0);
    while (wanted() > room && candidates.length) keep.splice(keep.indexOf(candidates.shift()), 1);
    table.style.minWidth = `${Math.min(needed(keep), needed(all()))}px`;

    const next = new Set(all().filter((column) => !keep.includes(column)).map((column) => column.key));
    if (next.size !== hidden.size || [...next].some((name) => !hidden.has(name))) {
      hidden = next;
      applyFit();
    }
    const flexible = keep.filter((column) => !column.width);
    const rest = room - needed(keep.filter((column) => column.width));
    return flexible.length > 0 && rest / flexible.length < CROWDED;
  }

  const shown = () => all().filter((column) => !hidden.has(column.key));
  const full = (column) => column.width ?? column.min ?? 180;
  const least = (column) => (tight ? (column.tight ?? column.width ?? 140) : full(column));
  const needed = (list) => list.reduce((sum, column) => sum + least(column), 0);

  function applyFit() {
    all().forEach((column, index) => {
      const hide = hidden.has(column.key);
      group.children[index].hidden = hide;
      head.children[index].hidden = hide;
      for (const { tr } of drawn.values()) tr.children[index].hidden = hide;
    });
    for (const { tr } of drawn.values()) {
      for (const part of tr.querySelectorAll("[data-gone]")) part.hidden = !hidden.has(part.dataset.gone);
      for (const part of tr.querySelectorAll("[data-kept]")) part.hidden = hidden.has(part.dataset.kept);
    }
    for (const { cell } of drawn.values()) if (cell) cell.colSpan = shown().length;
    order?.offer(all().filter((column) => column.sortable), hidden);
  }

  whenPlaced(measure);
  new ResizeObserver(measure).observe(wrap);

  // ---- the outside

  drawHead();
  measure();

  return {
    node,

    update({ rows, sort = null, dir = "desc", page = null }) {
      state = { rows, sort, dir, page };
      clicks += 1;
      wrap.removeAttribute("data-busy");
      showSort(sort, dir);
      drawBody();

      wrap.hidden = !rows.length;
      if (order && !rows.length) order.node.hidden = true;
      nothing.hidden = Boolean(rows.length);
      if (!rows.length) {
        const message = typeof config.empty === "function" ? config.empty() : config.empty;
        nothing.replaceChildren(message ?? emptyState("Nothing here"));
      }
      pager?.update(page);
    },

    /** Another set of columns, for the same rows. */
    setColumns(next, { fit: fits = fit } = {}) {
      columns = next;
      fit = fits;
      drawn = new Map([...drawn].map(([id, entry]) => [id, { ...entry, data: null }]));
      hidden = new Set();
      drawHead();
      showSort(state.sort, state.dir);
      drawBody();
      measure();
    },

    /** Dims the rows until the next `update`, if the wait is long. */
    busy() {
      wrap.setAttribute("data-busy", "");
    },
  };
}

/**
 * The order of the rows, for when a column that sorts has no room: its header
 * is gone, and with it the arrow and the way back to that order.
 */
function sortPicker(onPick) {
  let current = { sort: null, dir: "desc" };
  const select = h("select", { class: "select", "aria-label": "Sort by", onchange: () => onPick(select.value, "desc") });
  const flip = h(
    "button",
    { type: "button", class: "icon-btn small", onclick: () => onPick(current.sort, current.dir === "desc" ? "asc" : "desc") },
    icon("arrow-down"),
  );
  const node = h("div", { class: "order", hidden: true }, h("span", { text: "Sort by" }), select, flip);
  let offered = "";

  return {
    node,
    show(sort, dir) {
      current = { sort, dir };
      select.value = sort ?? "";
      flip.classList.toggle("up", dir === "asc");
      const label = dir === "asc" ? "Lowest or oldest first. Turn it around" : "Highest or newest first. Turn it around";
      flip.setAttribute("aria-label", label);
      flip.title = label;
    },
    offer(columns, hidden) {
      node.hidden = !columns.some((column) => hidden.has(column.key));
      const next = columns.map((column) => column.key).join();
      if (next === offered) return;
      offered = next;
      select.replaceChildren(...columns.map((column) => h("option", { value: column.key, text: column.label })));
      select.value = current.sort ?? "";
    },
  };
}

/* Less room than this is a phone's. */
const TIGHT = 480;
/* A cover and its gap take 76px, and a name needs about as much again. */
const CROWDED = 200;

/**
 * What a column that had no room leaves behind in another one's cell: `node`
 * shows while the column `key` is dropped, in place of `instead` if given.
 */
export function fold(key, node, instead) {
  return [
    h("span", { dataset: { gone: key }, hidden: true }, node),
    instead ? h("span", { dataset: { kept: key } }, instead) : null,
  ];
}

const TOGGLE = { key: "#toggle", label: "", title: "Details", width: 40, render: () => null };

function createPager(onPage) {
  let page = 1;
  let last = 1;
  const range = h("span", {});
  const position = h("span", {});
  const step = (delta) => () => {
    if (page + delta < 1 || page + delta > last) return;
    page += delta;
    show();
    onPage(page);
  };
  const show = () => {
    position.textContent = `${fmt.number(page)} of ${fmt.number(last)}`;
    previous.setAttribute("aria-disabled", String(page <= 1));
    next.setAttribute("aria-disabled", String(page >= last));
  };
  /* `aria-disabled` rather than `disabled`: on the last page the button under
     the pointer must not drop the focus. */
  const arrow = (name, label, delta) =>
    h("button", { type: "button", class: "icon-btn small", "aria-label": label, title: label, onclick: step(delta) }, icon(name));
  const previous = arrow("chevron-left", "Previous page", -1);
  const next = arrow("chevron-right", "Next page", 1);
  const node = h("nav", { class: "pager", "aria-label": "Pages" }, range, previous, position, next);

  return {
    node,
    update(envelope) {
      node.hidden = !envelope?.total;
      if (!envelope) return;
      page = envelope.page;
      last = Math.max(1, envelope.pageCount);
      const from = (page - 1) * envelope.perPage + 1;
      const to = Math.min(envelope.total, page * envelope.perPage);
      range.textContent =
        last === 1
          ? `${fmt.number(envelope.total)} in total`
          : `${fmt.number(from)} to ${fmt.number(to)} of ${fmt.number(envelope.total)}`;
      for (const part of [previous, position, next]) part.hidden = last === 1;
      show();
    },
  };
}

/** A table for a collection that arrives whole: no sorting, no pages. */
export function simpleTable({ rows, ...config }) {
  let index = 0;
  const ids = new WeakMap(rows.map((row) => [row, (index += 1)]));
  const table = createTable({ key: (row) => ids.get(row), ...config });
  table.update({ rows });
  return table.node;
}

// ----------------------------------------------------------------- toolbar

/**
 * A search box that waits for a pause in the typing. Returns `{ node, set }`;
 * `set` shows a value that came from the address, and leaves the box alone
 * while someone is typing in it.
 */
export function searchBox({ value, placeholder, onSearch }) {
  let timer;
  let sent = value ?? "";
  const send = () => {
    clearTimeout(timer);
    const next = input.value.trim();
    if (next === sent) return;
    sent = next;
    onSearch(next);
  };
  const input = h("input", {
    class: "input",
    type: "search",
    value: value ?? "",
    placeholder,
    "aria-label": placeholder,
    /* Every keystroke would be a query against the whole table. */
    oninput: () => {
      clearTimeout(timer);
      timer = setTimeout(send, 250);
    },
    onkeydown: (event) => {
      if (event.key !== "Enter") return;
      /* Asked for in so many words, so also when it was sent before: that may
         have failed. */
      sent = null;
      send();
    },
  });
  const node = h("div", { class: "search-box" }, icon("search"), input);

  return {
    node,
    set(next) {
      const text = next ?? "";
      if (text === sent) return;
      clearTimeout(timer);
      sent = text;
      if (input.value.trim() !== text) input.value = text;
    },
  };
}

export function toolbar(...children) {
  return h("div", { class: "toolbar" }, ...children);
}

// ---------------------------------------------------------- column chooser

/**
 * Which columns a screen shows, remembered per browser.
 *
 * A stored list is the operator's explicit choice and is taken literally;
 * nothing stored means the column's own `default` applies. Storing the
 * *visible* keys rather than the hidden ones is what lets a column ship
 * switched off and still be turned on: the two are indistinguishable if you
 * only record what was removed.
 */
const COLUMN_STORE = "hydra.columns.";

function storedColumns(id) {
  try {
    const raw = localStorage.getItem(COLUMN_STORE + id);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Whether the columns are the operator's own choice rather than the defaults. */
export const columnsChosen = (id) => storedColumns(id) !== null;

/** The columns to render, in the order the caller declared them. */
export function chooseColumns(id, columns) {
  const stored = storedColumns(id);
  return columns.filter(
    (column) => column.fixed || (stored ? stored.includes(column.key) : column.default !== false),
  );
}

/**
 * The control that changes the above: a checklist of every column the screen
 * can draw. It stays open while columns are ticked; `onChange` gets the new
 * list each time.
 */
export function columnMenu({ id, columns, onChange }) {
  const boxes = new Map(
    columns.map((column) => [
      column.key,
      h("input", {
        type: "checkbox",
        /* A screen has to keep something to identify a row by, so its anchor
           columns are shown as chosen and can't be unchosen. */
        disabled: Boolean(column.fixed),
        onchange: () => {
          const visible = columns.filter((entry) => boxes.get(entry.key).checked).map((entry) => entry.key);
          try {
            localStorage.setItem(COLUMN_STORE + id, JSON.stringify(visible));
          } catch {
            /* private mode: the choice lasts until the page is closed */
          }
          onChange(columns.filter((entry) => visible.includes(entry.key)));
        },
      }),
    ]),
  );
  const show = () => {
    const visible = new Set(chooseColumns(id, columns).map((column) => column.key));
    for (const [name, box] of boxes) box.checked = visible.has(name);
  };
  show();

  const panel = h(
    "div",
    { class: "menu", hidden: true, role: "group", "aria-label": "Columns" },
    ...columns.map((column) =>
      h("label", { class: "check" }, boxes.get(column.key), h("span", { text: column.title ?? column.label })),
    ),
    h("hr"),
    button("Reset to defaults", {
      kind: "quiet",
      small: true,
      onclick: () => {
        try {
          localStorage.removeItem(COLUMN_STORE + id);
        } catch {
          /* nothing was stored */
        }
        show();
        onChange(chooseColumns(id, columns));
      },
    }),
  );
  return menu("Columns", "columns-3", panel);
}

/** A button that opens a panel under it. Closes on Escape or a press outside. */
function menu(label, iconName, panel) {
  const trigger = button(label, { icon: iconName, onclick: () => set(panel.hidden) });
  trigger.setAttribute("aria-haspopup", "true");
  const anchor = h("div", { class: "menu-anchor" }, trigger, panel);

  const outside = (event) => {
    if (!anchor.contains(event.target)) set(false);
  };
  const escape = (event) => {
    if (event.key !== "Escape") return;
    set(false);
    /* The page may have been scrolled away from it since. */
    trigger.focus({ preventScroll: true });
  };
  /* Listens only while it is open, so a screen that is gone leaves nothing
     behind on the window. */
  const set = (open) => {
    panel.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
    const change = open ? addEventListener : removeEventListener;
    change("pointerdown", outside);
    change("keydown", escape);
  };
  trigger.setAttribute("aria-expanded", "false");
  return anchor;
}
