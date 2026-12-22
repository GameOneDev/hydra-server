/** Shared pieces: headings, controls, identities, overlays, messages. */

import { h, icon, initials } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";

// ------------------------------------------------------------------ layout

/**
 * A titled part of a screen. `note` is a few quiet words beside the title;
 * `actions` go to the end of the line. Pass `note` as a node to update it.
 */
export function section({ title, note, actions, lead }, ...body) {
  return h(
    "section",
    {},
    h(
      "div",
      { class: "head" },
      h("h2", { text: title }),
      note ? h("span", { class: "note" }, note) : null,
      actions ? h("div", { class: "end" }, actions) : null,
    ),
    lead ? h("p", { class: "lead" }, lead) : null,
    ...body,
  );
}

/** A quiet link at the end of a heading: "All games", "Details". */
export function more(label, href) {
  return h("a", { class: "more", href: href.startsWith("/") ? `#${href}` : href, text: label });
}

/** Headline numbers. Each: `{ label, value, sub, href, large }`. */
export function totals(items, { even = false } = {}) {
  return h(
    "dl",
    { class: `totals${even ? " even" : ""}${items[0]?.large ? " lead-first" : ""}` },
    ...items.filter(Boolean).map(({ label, value, sub, href, large }) => {
      const figure = h("dd", { class: `figure${large ? " large" : ""}`, text: value });
      return h(
        "div",
        {},
        h("dt", { text: label }),
        href ? h("a", { href: `#${href}`, "aria-label": `${label}: ${value}` }, figure) : figure,
        h("dd", { class: "sub", text: sub ?? "" }),
      );
    }),
  );
}

/**
 * Label and value pairs. Pairs that are null are skipped, so a caller can
 * write `value ? ["Label", value] : null`. `inline` puts them on one line.
 */
export function facts(pairs, { inline = false, className = "" } = {}) {
  const kept = pairs.filter(Boolean);
  const value = (content) => h("dd", {}, content);
  return inline
    ? h(
        "dl",
        { class: `strip ${className}` },
        ...kept.map(([label, content]) => h("div", {}, h("dt", { text: label }), value(content))),
      )
    : h(
        "dl",
        { class: `facts ${className}` },
        ...kept.flatMap(([label, content]) => [h("dt", { text: label }), value(content)]),
      );
}

/** Two lines in one cell: what it is, and a quieter line about it. `more` is a
 *  third, for what a dropped column leaves behind (see `fold` in table.js). */
export function twoLines(main, sub, { title, more, about } = {}) {
  /* What is cut off can be read by hovering over it. `about` is that text for
     a line made of several parts. */
  const all = about ?? (typeof sub === "string" ? sub : sub instanceof Element && !sub.title ? sub.textContent : null);
  return h(
    "div",
    { class: "two", title: title ?? null },
    h("span", { class: "cut" }, main),
    sub ? h("span", { class: "cut", title: all || null }, sub) : null,
    more ?? null,
  );
}

/** Nothing to show, said plainly, with what would change that. */
export function empty(title, detail, action) {
  return h(
    "div",
    { class: "empty" },
    h("b", { text: title }),
    detail ? h("p", { text: detail }) : null,
    action ?? null,
  );
}

// ---------------------------------------------------------------- controls

/** `kind`: "primary", "danger" or "quiet". Icon names are Lucide's. */
export function button(label, { icon: name, kind = "", small = false, onclick, title, act: id } = {}) {
  return h(
    "button",
    {
      type: "button",
      class: `btn ${kind}${small ? " small" : ""}`,
      title: title ?? null,
      onclick: onclick ?? null,
      dataset: id ? { act: id } : {},
    },
    name ? icon(name) : null,
    h("span", { class: "label-text", text: label }),
  );
}

/**
 * An icon on its own. `label` names it for screen readers and the tooltip.
 * `act` identifies it inside a table row, so the focus can come back to the
 * same button after the row is redrawn.
 */
export function iconButton(name, label, { onclick, small = false, danger = false, pressed, act: id } = {}) {
  return h(
    "button",
    {
      type: "button",
      class: `icon-btn${small ? " small" : ""}${danger ? " danger" : ""}`,
      "aria-label": label,
      title: label,
      "aria-pressed": pressed === undefined ? null : String(pressed),
      onclick: onclick ?? null,
      dataset: { act: id ?? name },
    },
    icon(name),
  );
}

/**
 * Runs an action behind a button and reports how it went.
 *
 * Never throws: a failure becomes a message, so no caller can forget it.
 * Resolves to `{ ok, value }`. `done` is the message for success, or a
 * function of the result; `busy` replaces the label while it runs, for things
 * that take seconds.
 *
 * The button keeps the focus while it works, which `disabled` would drop.
 */
export async function act(control, action, { done, busy } = {}) {
  if (control?.getAttribute("aria-busy") === "true") return { ok: false };

  const text = busy ? control?.querySelector(".label-text") : null;
  const label = text?.textContent;
  control?.setAttribute("aria-busy", "true");
  if (text) text.textContent = busy;

  try {
    const value = await action();
    const message = typeof done === "function" ? done(value) : done;
    if (message) toast(message);
    return { ok: true, value };
  } catch (error) {
    /* A 401 has its own message: the sign-in screen. */
    if (error.name !== "AbortError" && error.status !== 401) toast(error.message, "bad");
    return { ok: false, error };
  } finally {
    control?.removeAttribute("aria-busy");
    if (text) text.textContent = label;
  }
}

/**
 * A few exclusive choices. Returns `{ node, set }`; `set` moves the selection
 * without calling `onChange`.
 */
export function segmented({ options, value, onChange, label, small = false }) {
  const buttons = options.map((option) =>
    h("button", {
      type: "button",
      text: option.label,
      title: option.title ?? null,
      onclick: () => {
        set(option.value);
        onChange(option.value);
      },
    }),
  );
  const node = h(
    "div",
    { class: `seg${small ? " small" : ""}`, role: "group", "aria-label": label },
    ...buttons,
  );
  const set = (next) => {
    options.forEach((option, index) =>
      buttons[index].setAttribute("aria-pressed", String((option.value ?? "") === (next ?? ""))),
    );
  };
  set(value);
  return { node, set };
}

/**
 * Tabs. Returns `{ node, set, count }`: `set(id)` moves the selection,
 * `count(id, n)` puts a number beside a label. Arrow keys move between tabs.
 */
export function tabs({ items, active, onSelect, label }) {
  const buttons = new Map(
    items.map((item) => [
      item.id,
      h(
        "button",
        {
          type: "button",
          role: "tab",
          onclick: () => {
            set(item.id);
            onSelect(item.id);
          },
        },
        item.label,
        h("span", { class: "count" }),
      ),
    ]),
  );

  const node = h(
    "div",
    {
      class: "tabs",
      role: "tablist",
      "aria-label": label,
      onkeydown: (event) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        const all = [...buttons.values()];
        const at = all.indexOf(document.activeElement);
        if (at < 0) return;
        event.preventDefault();
        const target = all[(at + step + all.length) % all.length];
        target.focus({ preventScroll: true });
        target.click();
      },
    },
    ...buttons.values(),
  );

  const set = (id) => {
    for (const [key, node] of buttons) {
      node.setAttribute("aria-selected", String(key === id));
      node.tabIndex = key === id ? 0 : -1;
    }
    reveal(buttons.get(id));
  };
  /* On a phone the bar scrolls sideways. Only the bar: scrollIntoView would
     move the page too. */
  const reveal = (tab) => {
    if (!tab) return;
    const [bar, box] = [node.getBoundingClientRect(), tab.getBoundingClientRect()];
    if (box.left < bar.left) node.scrollLeft -= bar.left - box.left;
    else if (box.right > bar.right) node.scrollLeft += box.right - bar.right;
  };
  /* Fades the end of the bar while there are more tabs past it. */
  const fade = () => node.classList.toggle("goes-on", node.scrollLeft + node.clientWidth < node.scrollWidth - 1);
  node.addEventListener("scroll", fade, { passive: true });
  new ResizeObserver(() => {
    reveal(node.querySelector('[aria-selected="true"]'));
    fade();
  }).observe(node);
  const count = (id, value) => {
    buttons.get(id).lastChild.textContent =
      value === null || value === undefined ? "" : fmt.number(value);
    fade();
  };

  set(active);
  for (const item of items) if (item.count !== undefined) count(item.id, item.count);
  return { node, set, count };
}

/** On/off that applies at once. Returns `{ node, set }`. */
export function toggle({ label, checked, onChange }) {
  const node = h("button", {
    type: "button",
    class: "switch",
    role: "switch",
    "aria-label": label,
    title: label,
    dataset: { act: "toggle" },
    onclick: () => onChange(node.getAttribute("aria-checked") !== "true", node),
  });
  const set = (value) => node.setAttribute("aria-checked", String(Boolean(value)));
  set(checked);
  return { node, set };
}

/** A labelled control with an explanation under it. */
export function field(label, control, hint, { end } = {}) {
  const input = control.matches?.("input, select, textarea")
    ? control
    : control.querySelector("input, select, textarea");
  if (input && !input.id) input.id = `f${(fieldIds += 1)}`;
  const note = hint ? h("p", { class: "hint", id: `${input?.id}-hint` }, hint) : null;
  if (note) input?.setAttribute("aria-describedby", note.id);

  return h(
    "div",
    { class: "field" },
    end
      ? h("div", { class: "label" }, h("label", { for: input?.id, text: label }), end)
      : h("label", { for: input?.id, text: label }),
    control,
    note,
  );
}
let fieldIds = 0;

/** A checkbox that waits for a Save, with its label beside it. */
export function checkField(label, input, hint) {
  return h(
    "div",
    { class: "field" },
    h("label", { class: "check" }, input, h("span", { text: label })),
    hint ? h("p", { class: "hint", text: hint }) : null,
  );
}

/** Wraps an input so its unit shows inside the box. */
export function withUnit(input, unit) {
  return h("div", { class: "unit" }, input, h("span", { text: unit }));
}

/**
 * Ties an input to a value from the server without losing what is typed.
 *
 * `adopt(value)` shows a new server value only if the user hasn't changed the
 * old one, so a reload never throws away an unsaved edit. `dirty` says whether
 * they have. `saved()` makes what is typed the new baseline.
 */
export function bound(input, value) {
  const box = input.type === "checkbox";
  const read = () => (box ? input.checked : input.value);
  const write = (next) => {
    if (box) input.checked = Boolean(next);
    else input.value = next ?? "";
  };
  let base;

  const adopt = (next) => {
    const untouched = base === undefined || read() === base;
    const before = read();
    write(next);
    base = read();
    if (!untouched) write(before);
  };
  adopt(value);

  return {
    input,
    adopt,
    get dirty() {
      return read() !== base;
    },
    saved() {
      base = read();
    },
    revert() {
      write(base);
    },
  };
}

// ------------------------------------------------------------------- state

/** A moment, as "3 days ago" with the exact time on hover. Stays current. */
export function ago(value) {
  if (!value) return h("span", { class: "faint", text: "never" });
  return h("time", {
    datetime: new Date(value).toISOString(),
    title: fmt.dateTime(value),
    dataset: { ago: "" },
    text: fmt.relative(value),
  });
}

setInterval(() => {
  for (const node of document.querySelectorAll("time[data-ago]")) {
    const text = fmt.relative(node.dateTime);
    if (node.textContent !== text) node.textContent = text;
  }
}, 30_000);

/** The same over the calendar day, for tables sorted by time. */
export function agoAndDay(value) {
  return value ? twoLines(ago(value), fmt.day(value)) : ago(value);
}

/**
 * Something is wrong here. The only coloured text in a table, and it always
 * comes with a mark, so it doesn't depend on telling amber from grey.
 */
export function trouble(text, tone = "warn", { title } = {}) {
  return h(
    "span",
    { class: `trouble ${tone}`, title: title ?? null },
    icon(tone === "bad" ? "circle-alert" : "triangle-alert", 14),
    text,
  );
}

/** How a filling quota is doing: amber when it is nearly full, red when it is. */
export const quotaTone = (ratio) => (ratio >= 1 ? "bad" : ratio >= 0.85 ? "warn" : "");

const BLOCKS = 15;

/** A game's achievements as "34 of 50". Launchers send only the unlocked ones,
 *  and the total is null where no store gives it; then it is just "34". */
export function unlockedOf({ unlocked, total }) {
  return total ? `${fmt.number(unlocked)} of ${fmt.number(total)}` : fmt.number(unlocked);
}

export function unlockedShare({ unlocked, total }) {
  if (!total) return h("span", { class: "faint", text: "Total unknown" });
  const share = unlocked / total;
  /* 292 of 293 is not 100%, and 1 of 293 not 0%. */
  const shown = share > 0 && share < 1 ? Math.min(0.99, Math.max(0.01, share)) : share;
  return meter(share, { label: `${fmt.percent(shown)} unlocked` });
}

/**
 * The block meter: fifteen blocks, like a memory card, the last one filled to
 * the exact share. `wide` is the full-width one a screen shows its quota with.
 *
 * With `limit`, running out turns it amber from 85% and red at 100%.
 */
export function meter(ratio, { wide = false, small = false, limit = false, label } = {}) {
  const share = Math.max(0, Math.min(1, Number(ratio) || 0));
  const tone = limit ? quotaTone(share) : "";

  return h(
    "span",
    {
      class: ["meter", wide ? "wide" : "", small ? "small" : "", tone].filter(Boolean).join(" "),
      role: "img",
      "aria-label": label ?? fmt.percent(share, 1),
      title: label ?? fmt.percent(share, 1),
    },
    ...Array.from({ length: BLOCKS }, (_, index) => {
      const fill = Math.max(0, Math.min(1, share * BLOCKS - index));
      if (!fill) return h("i");
      /* Anything above zero shows at least a sliver. */
      const node = h("i");
      node.style.setProperty("--part", `${Math.max(fill * 100, wide ? 4 : 20)}%`);
      return node;
    }),
  );
}

/** Rows of label, meter and number. Each: `{ label, count, share, value }`. */
export function shares(items) {
  return h(
    "ul",
    { class: "rail-list" },
    ...items.map(({ label, href, count, share, limit, value, title, instead }) =>
      h(
        "li",
        { title: title ?? null },
        h(
          "span",
          { class: "cut" },
          href ? h("a", { class: "link", href: `#${href}`, text: label }) : label,
          count === undefined || count === null ? null : h("em", { text: fmt.number(count) }),
        ),
        instead ? h("span", { class: "small faint", text: instead }) : meter(share, { limit }),
        h("span", { text: value }),
      ),
    ),
  );
}

const STORAGE_NAMES = {
  cloudSaves: "Cloud saves",
  backups: "Save backups",
  emulationSaves: "Emulation saves",
  artwork: "Custom images",
  souvenirs: "Souvenirs",
  hdScreenshots: "HD screenshots",
};

/** Storage split by kind, the way every screen shows it. */
export function storageShares(entries, { counts = {} } = {}) {
  const total = entries.reduce((sum, entry) => sum + (entry.bytes || 0), 0);
  return shares(
    entries.map((entry) => ({
      label: STORAGE_NAMES[entry.key] ?? entry.label,
      count: counts[entry.key],
      share: total ? entry.bytes / total : 0,
      value: fmt.bytes(entry.bytes),
    })),
  );
}

const KIND_NAMES = { cloud: "Cloud save", legacy: "Backup", emulation: "Emulation save" };

/** What a save is, in words: "Cloud save v3, older version". */
export function saveKind(row) {
  const parts = [`${KIND_NAMES[row.kind] ?? row.kind}${row.version ? ` v${row.version}` : ""}`];
  if (row.state === "superseded") parts.push("older version");
  if (row.isFrozen) parts.push("frozen");
  if (row.shareCount) parts.push(`shared ${row.shareCount === 1 ? "once" : `${row.shareCount} times`}`);
  if (row.label) parts.push(row.label);
  return parts.join(", ");
}

// -------------------------------------------------------------- identities

/** Tries the addresses in turn and shows `fallback` when none can be loaded. */
function picture(sources, className, fallback) {
  const [src, ...rest] = [sources].flat().filter(Boolean);
  const image = h("img", { class: className, src, alt: "", loading: "lazy", decoding: "async" });
  image.addEventListener("error", () => {
    if (rest.length) image.src = rest.shift();
    else image.replaceWith(fallback());
  });
  return image;
}

export function avatar(user, { large = false } = {}) {
  const size = large ? "avatar large" : "avatar";
  const letters = () =>
    h("span", { class: size, "aria-hidden": "true", text: initials(user?.displayName || user?.id || "") });
  return user?.profileImageUrl ? picture(user.profileImageUrl, size, letters) : letters();
}

export function cover(game, { large = false, fallback = "gamepad-2" } = {}) {
  const size = large ? "cover large" : "cover";
  const blank = () => h("span", { class: size, "aria-hidden": "true" }, icon(fallback));
  if (!game?.coverUrl) return blank();
  return picture([large ? fmt.steamPicture(game.coverUrl, "header") : null, game.coverUrl], size, blank);
}

export function userCell(user, { link = true, sub, about } = {}) {
  if (!user?.id) return h("span", { class: "faint", text: "Nobody" });
  const name = fmt.userName(user);
  return h(
    "div",
    { class: "who" },
    avatar(user),
    twoLines(
      link ? h("a", { class: "link", href: `#${fmt.userPath(user)}` }, h("b", { text: name })) : h("b", { text: name }),
      sub ?? (user.username ? `@${user.username}` : user.id),
      { title: name, about },
    ),
  );
}

/** The computers someone syncs from. */
export function deviceList(devices) {
  return h(
    "ul",
    { class: "devices" },
    ...devices.map((device) =>
      h(
        "li",
        {},
        twoLines(
          device.hostname,
          `${device.platform ? fmt.platform(device.platform) : "Unknown system"}, ${fmt.plural(device.items, "upload")}`,
          { title: device.hostname },
        ),
        ago(device.lastSeenAt),
      ),
    ),
  );
}

/** `sub` replaces the store id under the name, `more` is a line below it.
 *  `unknown`: without an ID it is still a game, just not known which. */
export function gameCell(game, { link = true, sub, more, fallback, unknown = false } = {}) {
  if (!game?.objectId) {
    /* A memory card belongs to no single game, and is still something. */
    const none = h("span", { class: "faint", text: unknown ? "Unknown game" : "No game" });
    return sub || more || unknown ? h("div", { class: "game" }, cover(null, { fallback }), twoLines(none, sub, { more })) : none;
  }
  const name = fmt.gameName(game);
  return h(
    "div",
    { class: "game" },
    cover(game, { fallback }),
    twoLines(
      link ? h("a", { class: "link", href: `#${fmt.gamePath(game)}` }, h("b", { text: name })) : h("b", { text: name }),
      sub ?? fmt.gameSub(game),
      { title: name, more },
    ),
  );
}

/** A picture with a caption: `{ src, title, sub, href, action }`. */
export function shot({ src, title, sub, href, action }) {
  const blank = () => h("span", { class: "shot" }, icon("image"));
  const image = src ? picture(src, "shot", blank) : blank();
  return h(
    "figure",
    {},
    href
      ? h("a", { href, target: "_blank", rel: "noreferrer", "aria-label": `Open the picture for ${title}` }, image)
      : image,
    h(
      "figcaption",
      {},
      h(
        "div",
        { class: "two" },
        h("span", { class: "cut", title, text: title }),
        sub ? h("span", { class: "small cut" }, sub) : null,
      ),
      action ?? null,
    ),
  );
}

export function gallery(...figures) {
  return h("div", { class: "gallery" }, ...figures);
}

// ---------------------------------------------------------------- messages

const ALERT_ICONS = { critical: "circle-alert", warning: "triangle-alert", info: "info" };

/** Things that need someone, each with the way to deal with it. */
export function alertList(alerts) {
  return h(
    "ul",
    { class: "panel alerts" },
    ...alerts.map((alert) =>
      h(
        "li",
        { class: `is-${alert.level}` },
        icon(ALERT_ICONS[alert.level] ?? "info"),
        h(
          "div",
          {},
          h("b", { text: alert.title }),
          h("p", { text: alert.detail }),
          alert.action
            ? h("a", { class: "btn small", href: alert.action.route, text: alert.action.label })
            : null,
        ),
      ),
    ),
  );
}

/** A message inside a form or above a table. Tone: "", "warn" or "bad". */
export function notice({ title, detail, tone = "", action, icon: name }) {
  return h(
    "div",
    { class: `notice ${tone}`, role: tone ? "alert" : "status" },
    icon(name ?? { warn: "triangle-alert", bad: "circle-alert" }[tone] ?? "info"),
    h("div", {}, title ? h("b", { text: title }) : null, detail ?? null),
    action ?? null,
  );
}

let toastHost = null;

/** Tone: "" for done, "bad" for failed, "note" for neither, "info" for in
 *  progress. Returns the node, so a caller can remove an "in progress" one. */
export function toast(message, tone = "") {
  if (!toastHost) {
    toastHost = h("div", { class: "toasts", popover: "manual", role: "status" });
    document.body.append(toastHost);
  }

  const node = h(
    "div",
    { class: `toast ${tone}`, role: tone === "bad" ? "alert" : null },
    icon({ bad: "circle-alert", note: "info", info: "clock" }[tone] ?? "check"),
    h("div", { text: message }),
  );
  toastHost.append(node);

  /* A dialog covers everything outside it. Showing the popover again puts the
     messages back on top of whatever opened since. */
  if (toastHost.matches(":popover-open")) toastHost.hidePopover();
  toastHost.showPopover();

  const remove = () => {
    node.remove();
    if (!toastHost.childElementCount && toastHost.matches(":popover-open")) toastHost.hidePopover();
  };
  let timer;
  const wait = () => {
    if (tone !== "info") timer = setTimeout(remove, tone === "bad" ? 8000 : 4000);
  };
  node.addEventListener("pointerenter", () => clearTimeout(timer));
  node.addEventListener("pointerleave", wait);
  wait();

  node.dismiss = remove;
  return node;
}

// ---------------------------------------------------------------- overlays

const overlays = new Set();

/**
 * Closes everything on top of the page: another screen is about to show. One
 * with unsaved edits asks first, unless `force` is set.
 */
export function closeOverlays({ force = false, kept = false } = {}) {
  for (const { request, finish, keep } of [...overlays]) {
    if (force) finish();
    else if (keep === kept) request();
  }
}

/**
 * Asks what is open over the screen whether it may go, before the screen does:
 * a drawer with unsaved edits. Returns null if there is no question, or a
 * promise of the answer. One that may go is closed. `signal` takes the
 * question back.
 */
export function askOverlays(signal) {
  for (const { mayGo, finish, keep } of [...overlays].reverse()) {
    const answer = keep || mayGo(signal);
    if (!(answer instanceof Promise)) continue;
    return answer.then((sure) => {
      if (sure) finish();
      return sure;
    });
  }
  return null;
}

/**
 * The part every overlay shares. A native dialog, so the browser keeps the
 * focus inside, returns it afterwards, and stacks one on another.
 *
 * `mayClose` is asked before Escape, the backdrop or the close button takes
 * effect, and may return a promise.
 */
function overlay(className, label, { mayClose, onClose, keep = false } = {}) {
  const dialog = h("dialog", { class: className, "aria-label": label });
  let question = null;
  let closed = false;

  const finish = () => {
    if (closed) return;
    closed = true;
    overlays.delete(entry);
    if (dialog.open) dialog.close();
    dialog.remove();
    onClose?.();
  };
  /* True, or a promise of the answer. Asked once, however many wait for it. */
  const mayGo = (signal) => {
    if (question) return question;
    const answer = mayClose ? mayClose(signal) : true;
    if (!(answer instanceof Promise)) return answer;
    return (question = answer.finally(() => (question = null)));
  };
  /* Waits only if there is a question to answer: whoever opens the next screen
     looks at the focus right after this. */
  const request = () => {
    if (question || closed) return;
    const answer = mayGo();
    if (!(answer instanceof Promise)) return void (answer && finish());
    return answer.then((sure) => sure && finish());
  };

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    request();
  });
  dialog.addEventListener("close", finish);
  /* Only a press that starts and ends outside: selecting text in a field and
     letting go over the backdrop is not a wish to leave. */
  let outside = false;
  const isOutside = (event) => {
    if (event.target !== dialog) return false;
    const box = dialog.getBoundingClientRect();
    return (
      event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom
    );
  };
  dialog.addEventListener("pointerdown", (event) => (outside = isOutside(event)));
  dialog.addEventListener("click", (event) => {
    if (outside && isOutside(event)) request();
  });

  const entry = { request, finish, keep, mayGo };
  overlays.add(entry);
  return {
    dialog,
    request,
    finish,
    show() {
      document.body.append(dialog);
      dialog.showModal();
    },
  };
}

/** For overlays that bring their own content (a node or several): the search,
 *  the menu of a small screen. With `keep` it isn't part of the screen under
 *  it, and stays when another one arrives. */
export function openOverlay(className, label, content, options) {
  const { dialog, finish, show } = overlay(className, label, options);
  dialog.append(...[content].flat());
  show();
  return finish;
}

/**
 * A question or a small form. `actions(close)` returns the buttons;
 * `onDismiss` runs when it is left without using one of them.
 */
export function openModal({ title, body, actions, onDismiss }) {
  let answered = false;
  const { dialog, finish, show } = overlay("modal", title, {
    onClose: () => {
      if (!answered) onDismiss?.();
    },
  });
  const close = () => {
    answered = true;
    finish();
  };
  dialog.append(
    h("h2", { text: title }),
    h("div", { class: "body" }, body),
    h("div", { class: "foot" }, ...actions(close)),
  );
  show();
  return close;
}

/**
 * Yes or no. Resolves false for every way of backing out.
 *
 * `requireText` has to be typed exactly before the action unlocks, for the
 * few operations that clicking again can't undo. `signal` takes the question
 * back, which counts as no.
 */
export function confirm({ title, body, confirmLabel = "Confirm", danger = false, requireText, signal }) {
  return new Promise((resolve) => {
    const go = button(confirmLabel, { kind: danger ? "danger" : "primary" });
    go.disabled = Boolean(requireText);

    const typed = requireText
      ? h("input", {
          class: "input",
          autocomplete: "off",
          autofocus: true,
          oninput: () => {
            go.disabled = typed.value.trim() !== requireText;
          },
          onkeydown: (event) => {
            if (event.key !== "Enter" || go.disabled) return;
            /* The dialog is gone before the key is up. Unhandled, it would
               press the button the focus returns to and ask again. */
            event.preventDefault();
            go.click();
          },
        })
      : null;

    const dismiss = openModal({
      title,
      body: [
        typeof body === "string" ? h("p", { class: "wrap-any", text: body }) : body,
        requireText ? field(`Type “${requireText}” to confirm`, typed) : null,
      ],
      onDismiss: () => resolve(false),
      actions: (close) => {
        go.addEventListener("click", () => {
          close();
          resolve(true);
        });
        return [
          button("Cancel", {
            onclick: () => {
              close();
              resolve(false);
            },
          }),
          go,
        ];
      },
    });
    signal?.addEventListener("abort", () => {
      dismiss();
      resolve(false);
    });
  });
}

/** A side panel for working on one thing without losing the list behind it. */
export function openDrawer({ title, subtitle, body, beforeClose, onClose }) {
  const { dialog, request, show } = overlay("drawer", title, { mayClose: beforeClose, onClose });
  dialog.append(
    h(
      "header",
      {},
      h("div", {}, h("h2", { text: title }), subtitle ? h("p", { text: subtitle }) : null),
      iconButton("x", "Close", { onclick: request }),
    ),
    h("div", { class: "body" }, body),
  );
  show();
  return request;
}

/** A read-only value with a button that copies it. `name` says what it is. */
export function copyField(value, { label = "Copy", name } = {}) {
  const input = h("input", { class: "input mono", "aria-label": name, value, readonly: true, onfocus: () => input.select() });
  const copy = button(label, {
    icon: "copy",
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(value);
        toast("Copied");
      } catch (_) {
        /* No clipboard without HTTPS: leave it selected for Ctrl+C. */
        input.focus();
        toast("Press Ctrl+C to copy", "info");
        setTimeout(() => document.querySelector(".toast.info")?.dismiss?.(), 4000);
      }
    },
  });
  return h("div", { class: "row" }, input, copy);
}

// ------------------------------------------------------------------ detail

/** What an event kept besides its summary, one line's worth. */
export function detailSummary(detail, limit = 4) {
  const entries = Object.entries(detail ?? {}).filter(([, value]) => value !== null && value !== "");
  if (!entries.length) return null;
  const text = entries
    .slice(0, limit)
    .map(([key, value]) => `${fmt.label(key)}: ${brief(value)}`)
    .join(", ");
  const rest = entries.length > limit ? `, ${entries.length - limit} more` : "";
  return h("span", { class: "small dim cut", style: { display: "block" }, title: text + rest, text: text + rest });
}

function brief(value) {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") return fmt.number(value);
  if (Array.isArray(value)) return fmt.plural(value.length, "item");
  if (typeof value === "object") return "see details";

  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) return fmt.relative(text);
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

/**
 * Facts, then longer text with room to wrap, then the raw detail: what an
 * expanded row of the history or of a task's log shows.
 */
export function detailPanel(pairs, detail, description) {
  return h(
    "div",
    { class: "stack tight" },
    pairs?.some(Boolean) ? facts(pairs) : null,
    description
      ? h("p", { class: "dim", style: { whiteSpace: "pre-wrap", maxWidth: "80ch" }, text: description })
      : null,
    detail ? h("pre", { class: "code mono", text: JSON.stringify(detail, null, 2) }) : null,
  );
}
