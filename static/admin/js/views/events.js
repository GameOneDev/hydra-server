/**
 * Everything the server recorded: syncs, sign-ins, what an admin did, and
 * background work, with the filters to answer one question at a time.
 */

import { h, fill, icon } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api, getPage } from "/assets/shared/js/api.js";
import { ago, button, detailPanel, detailSummary, empty, facts, gameCell, segmented, trouble, twoLines, userCell } from "/assets/shared/js/components/ui.js";
import { chooseColumns, columnMenu, columnsChosen, createTable, fold, searchBox, toolbar } from "/assets/shared/js/components/table.js";
import { ACTORS, eventIcon, eventText } from "/assets/shared/js/components/events.js";

const CATEGORIES = { sync: "Syncs", auth: "Sign-ins", admin: "Admin", system: "System" };
const SEVERITIES = { info: "Normal", warning: "Warning", critical: "Critical" };

const FILTERS = ["q", "category", "severity", "kind", "userId", "from", "to"];
/* The ones behind "More filters". */
const TUCKED = ["kind", "from", "to"];

export default {
  title: "History",

  create(ctx) {
    const search = searchBox({
      value: ctx.query.q,
      placeholder: "Search events, people and games",
      onSearch: (q) => ctx.setQuery({ q, page: null }),
    });
    const category = segmented({
      label: "Category",
      value: ctx.query.category,
      options: [{ label: "All", value: "" }, ...Object.entries(CATEGORIES).map(([value, label]) => ({ label, value }))],
      onChange: (value) => {
        /* A kind belongs to one category. Kept across another, it would
           match nothing. */
        const known = kinds.all.find((entry) => entry.kind === ctx.query.kind);
        const clash = value && known && known.category !== value;
        ctx.setQuery({ category: value, page: null, ...(clash ? { kind: null } : {}) });
      },
    });
    const severity = segmented({
      label: "Severity",
      value: ctx.query.severity,
      options: [
        { label: "Any", value: "", title: "Any severity" },
        { label: "Warnings", value: "warning" },
        { label: "Critical", value: "critical" },
      ],
      onChange: (value) => ctx.setQuery({ severity: value, page: null }),
    });

    const kinds = kindPicker((kind) => ctx.setQuery({ kind, page: null }));
    const from = dateInput("From the start of this day, in UTC", (value) => ctx.setQuery({ from: value, page: null }));
    const to = dateInput("To the end of this day, in UTC", (value) => ctx.setQuery({ to: value, page: null }));
    const tucked = toolbar(
      kinds.node,
      h("label", { class: "row small dim" }, "From", from),
      h("label", { class: "row small dim" }, "to", to),
      /* The server cuts days at midnight UTC; the times in the table are the
         reader's own. */
      new Date().getTimezoneOffset() ? h("span", { class: "small faint", text: "in UTC" }) : null,
    );
    const more = button("More filters", { icon: "sliders-horizontal", onclick: () => showTucked(tucked.hidden) });
    const inUse = h("span", { class: "faint" });
    more.append(inUse);
    const showTucked = (open) => {
      tucked.hidden = !open;
      more.setAttribute("aria-expanded", String(open));
    };
    showTucked(false);

    const columns = columnMenu({ id: "events", columns: COLUMNS, onChange: (next) => table.setColumns(next, { fit: !columnsChosen("events") }) });
    columns.querySelector(".btn").classList.add("small");

    /* Both take themselves away, so the focus goes to the first filter. */
    const drop = (keys) => {
      search.node.querySelector("input").focus({ preventScroll: true });
      ctx.setQuery(Object.fromEntries([...keys, "page"].map((key) => [key, null])));
    };
    const personName = h("span", { class: "cut", style: { maxWidth: "240px" } });
    const person = h(
      "button",
      { type: "button", class: "btn small", title: "Show everyone’s events again", onclick: () => drop(["userId"]) },
      personName,
      icon("x", 14),
    );
    const counts = h("div", { class: "row wrap", style: { gap: "4px 16px" } });
    const clear = button("Clear filters", { kind: "quiet", small: true, onclick: () => drop(FILTERS) });
    const names = new Map();

    const table = createTable({
      label: "Events",
      columns: chooseColumns("events", COLUMNS),
      /* Chosen columns are all shown, whatever the width. The defaults make
         way: a row opens to everything they say. */
      fit: !columnsChosen("events"),
      onSort: (_, dir) => ctx.setQuery({ dir, page: null }),
      onPage: (page) => ctx.setQuery({ page }),
      expand: { label: "Details", load: details },
      empty: () =>
        FILTERS.some((key) => ctx.query[key])
          ? empty("No events match", "Try fewer filters or a longer range of days.")
          : empty("Nothing has happened yet", "Syncs, sign-ins and changes made here show up as they happen."),
    });
    /* What opens under a row measures itself against the page, not against
       the table, which can be wider and scroll sideways. */
    table.node.style.containerType = "inline-size";

    return {
      node: h(
        "div",
        {},
        toolbar(search.node, category.node, severity.node, more),
        tucked,
        h("div", { class: "about row" }, h("div", { class: "row wrap", style: { flex: "1" } }, person, counts, clear), columns),
        table.node,
      ),

      async load({ query, signal, reason, changed }) {
        search.set(query.q);
        category.set(query.category);
        severity.set(query.severity);
        kinds.show(query);
        put(from, "value", query.from);
        put(from, "max", query.to);
        put(to, "value", query.to);
        put(to, "min", query.from);
        const active = TUCKED.filter((key) => query[key]).length;
        inUse.textContent = active;
        inUse.hidden = !active;
        if (active && reason !== "refresh" && changed(...TUCKED)) showTucked(true);

        const dir = query.dir ?? "desc";
        const [page, known] = await Promise.all([
          getPage(
            "/admin/api/events",
            { ...Object.fromEntries(FILTERS.map((key) => [key, query[key]])), dir, page: query.page, perPage: 50 },
            { signal },
          ),
          changed() ? api.get("/admin/api/events/kinds", null, { signal }) : null,
        ]);

        if (known) kinds.update(known, query);
        if (query.userId && page.rows.length) names.set(query.userId, fmt.userName(page.rows[0].user));
        personName.textContent = `Only ${names.get(query.userId) ?? query.userId}`;
        person.hidden = !query.userId;
        clear.hidden = !FILTERS.some((key) => query[key]);
        fill(counts, howMany(page, query));
        table.update({ rows: page.rows, sort: "at", dir, page });
      },
    };
  },
};

/** "1,064 events", and how many of them went wrong. */
function howMany(page, query) {
  const count = (severity) => page.bySeverity.find((entry) => entry.severity === severity)?.count;
  const warnings = count("warning");
  const critical = count("critical");
  return [
    page.total && !query.severity ? h("span", { text: fmt.plural(page.total, "event") }) : null,
    warnings ? trouble(fmt.plural(warnings, "warning")) : null,
    critical ? trouble(`${fmt.number(critical)} critical`, "bad") : null,
  ];
}

// ----------------------------------------------------------------- filters

function dateInput(title, onChange) {
  const input = h("input", {
    class: "input",
    type: "date",
    title,
    onchange: () => {
      /* Typing 2026 goes through the years 2, 20 and 202. */
      if (!input.value || input.value > "1970") onChange(input.value);
    },
  });
  return input;
}

/* Writing to a date field, even what it already has, throws away the part of
   a date that is being typed. */
function put(input, property, value = "") {
  if (input[property] !== value) input[property] = value;
}

/** The kinds that were ever recorded, by category. */
function kindPicker(onChange) {
  const node = h("select", {
    class: "select",
    "aria-label": "Kind of event",
    style: { maxWidth: "320px" },
    onchange: () => onChange(node.value),
  });
  let all = [];
  let drawn = "";

  const option = (entry) => h("option", { value: entry.kind, text: `${kindName(entry.kind)} (${fmt.number(entry.count)})` });

  function show(query) {
    const listed = all.filter((entry) => !query.category || entry.category === query.category);
    /* From a link: a family like "cloud_save.", or a kind whose events have
       been cleaned up since. */
    const unlisted = query.kind && !listed.some((entry) => entry.kind === query.kind) ? query.kind : null;
    const next = JSON.stringify([listed, unlisted]);
    if (next !== drawn) {
      drawn = next;
      fill(
        node,
        h("option", { value: "", text: "Any kind of event" }),
        unlisted ? h("option", { value: unlisted, text: kindName(unlisted) }) : null,
        ...Object.entries(CATEGORIES).map(([category, label]) => {
          const group = listed.filter((entry) => entry.category === category);
          return group.length ? h("optgroup", { label }, ...group.map(option)) : null;
        }),
      );
    }
    node.value = query.kind ?? "";
  }

  return {
    node,
    show,
    get all() {
      return all;
    },
    update(next, query) {
      all = next;
      show(query);
    },
  };
}

/* What an event is, for the kinds whose id doesn't already say it. */
const KIND_NAMES = {
  "cloud_save.committed": "Cloud save upload",
  "cloud_save.quota_exceeded": "Cloud save over quota",
  "backup.created": "Backup upload",
  "emulation_save.synced": "Emulation save upload",
  "souvenir.synced": "Souvenir upload",
  "hidden_games.hidden": "Game hidden",
  "hidden_games.unhidden": "Game shown again",
  "storage.quota_exceeded": "Upload over quota",
  "storage.hash_mismatch": "Damaged upload",
  "user.online": "Launcher online",
  "user.first_seen": "New user",
  "auth.admin.login": "Admin sign-in",
  "auth.admin.failed": "Failed admin sign-in",
  "auth.admin.locked": "Admin sign-in locked",
  "auth.portal.login": "Portal sign-in",
  "auth.portal.failed": "Failed portal sign-in",
  "admin.backup.deleted": "Database backup deleted",
  "admin.backup.downloaded": "Database backup downloaded",
  "admin.backup.restored": "Database restored",
  "admin.backup.uploaded": "Database backup uploaded",
  "admin.launcher.floor_overridden": "Launcher minimum lowered",
  "admin.launcher.floor_restored": "Launcher minimum restored",
  "admin.maintenance": "Maintenance",
  "admin.report.dismissed": "Reports dismissed",
  "admin.report.reopened": "Reports reopened",
  "admin.save.deleted": "Save deleted by admin",
  "admin.save.frozen": "Backup frozen",
  "admin.save.unfrozen": "Backup unfrozen",
  "admin.schedule.updated": "Schedule changed",
  "admin.settings.reset": "Settings reset",
  "admin.settings.updated": "Settings changed",
  "admin.souvenir.hidden": "Souvenir hidden by admin",
  "admin.souvenir.removed": "Souvenir deleted by admin",
  "admin.task.run": "Task run by hand",
  "admin.user.blocked": "User blocked",
  "admin.user.unblocked": "User unblocked",
  "admin.user.deleted": "User deleted",
  "admin.user.limits": "User limits changed",
  "admin.user.portal_link": "Portal link created",
  "admin.user.purged": "User data deleted",
  "admin.webhook.created": "Webhook added",
  "admin.webhook.updated": "Webhook changed",
  "admin.webhook.deleted": "Webhook removed",
  "system.started": "Server start",
  "system.backup": "Database backup",
  "system.gc": "Unused files deleted",
  "system.integrity": "Integrity check",
  "system.task.ran": "Scheduled task",
  "system.task.failed": "Failed scheduled task",
  "system.webhook_test": "Webhook test",
};

/** "cloud_save.restored" -> "Cloud save restored". */
function kindName(kind) {
  return KIND_NAMES[kind] ?? fmt.label(kind.replace(/[._]+/g, " ").trim()).replace(/^Hd /, "HD ");
}

// ----------------------------------------------------------------- columns

/**
 * Every column this screen can draw, in table order. The keys are what a
 * browser remembers the choice by. `fixed` ones tell rows apart and always
 * show; `default: false` ones wait in the menu.
 */
const COLUMNS = [
  {
    key: "at",
    label: "When",
    fixed: true,
    sortable: true,
    width: 120,
    tight: 112,
    render: (row) => twoLines(ago(row.at), `${fmt.day(row.at)}, ${fmt.clock(row.at)}`),
  },
  { key: "kind", label: "Event", fixed: true, min: 240, render: eventCell },
  {
    key: "user",
    label: "User",
    width: 160,
    drop: 1,
    render: (row) => (row.user?.id ? userCell(row.user) : h("span", { class: "faint", text: actorName(row) })),
  },
  /* Who did it, not who it was about: the same person for a sync, two
     different ones for a report. */
  { key: "actor", label: "Done by", title: "Done by", default: false, width: 144, render: actorCell },
  { key: "game", label: "Game", width: 200, drop: 2, render: (row) => (row.game?.objectId ? gameCell(row.game) : null) },
  { key: "ip", label: "IP address", width: 116, drop: 4, render: (row) => (row.ip ? h("span", { class: "mono dim wrap-any", text: row.ip }) : null) },
  { key: "category", label: "Category", default: false, width: 104, render: (row) => h("span", { class: "dim", text: categoryName(row) }) },
  { key: "size", label: "Size", num: true, width: 84, drop: 3, render: (row) => (row.sizeBytes ? fmt.bytes(row.sizeBytes) : null) },
  /* What an event kept that no column is made for: file counts, versions,
     the reason of a failure. */
  { key: "other", label: "Other details", default: false, width: 320, render: (row) => detailSummary(splitDetail(row.detail).rest) },
  /* Off by default: the event itself carries the mark and the colour. */
  { key: "severity", label: "Severity", default: false, width: 112, render: severityCell },
];

const categoryName = (row) => CATEGORIES[row.category] ?? fmt.label(row.category);
const severityName = (row) => SEVERITIES[row.severity] ?? fmt.label(row.severity);

function eventCell(row) {
  const tone = { warning: "warn", critical: "bad" }[row.severity];
  return h(
    "div",
    { class: "row", style: { gap: "12px" } },
    h("span", { class: tone ?? "faint" }, eventIcon(row)),
    h(
      "div",
      { class: "two" },
      h("span", { class: `cut ${tone ?? ""}`, title: row.summary }, tone ? h("span", { class: "sr", text: `${severityName(row)}: ` }) : null, eventText(row)),
      h("span", { class: "cut", title: row.kind }, fold("user", row.user?.id ? fmt.userName(row.user) : actorName(row), kindName(row.kind))),
    ),
  );
}

function severityCell(row) {
  if (row.severity === "info") return h("span", { class: "faint", text: severityName(row) });
  return trouble(severityName(row), row.severity === "critical" ? "bad" : "warn");
}

function actorName(row) {
  return ACTORS[row.actor] ?? row.actor ?? "Unknown";
}

/** The server keeps who acted as "user:<id>" and nothing else about them. */
function actorCell(row) {
  const id = /^user:(.+)$/.exec(row.actor ?? "")?.[1];
  if (!id) return h("span", { class: "dim", text: actorName(row) });
  const self = id === row.user?.id;
  return h("a", {
    class: `link cut ${self ? "" : "mono"}`,
    style: { display: "block" },
    href: `#${fmt.userPath({ id })}`,
    text: self ? fmt.userName(row.user) : id,
  });
}

// ----------------------------------------------------------------- details

/** The description is long and has its own place, so the rest goes without. */
function splitDetail(detail) {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return { rest: detail, description: null };
  const { description, ...rest } = detail;
  return { rest: Object.keys(rest).length ? rest : null, description };
}

function details(row) {
  const { rest, description } = splitDetail(row.detail);
  const id = (text) => h("div", { class: "mono faint", text });

  return h(
    "div",
    { class: "halves", style: { position: "sticky", left: "0", maxWidth: "calc(100cqi - 40px)", marginLeft: "40px", gap: "20px 32px" } },
    facts([
      /* In full: the row cuts it. */
      ["Event", h("span", { style: { color: "var(--text)" }, text: eventText(row) })],
      ["Recorded", fmt.dateTime(row.at)],
      ["Kind", [kindName(row.kind), id(row.kind)]],
      ["Category", categoryName(row)],
      ["Severity", severityName(row)],
      ["Done by", actorCell(row)],
      row.ip ? ["IP address", h("span", { class: "mono", text: row.ip })] : null,
      row.user?.id ? ["User", [h("a", { class: "link", href: `#${fmt.userPath(row.user)}`, text: fmt.userName(row.user) }), id(row.user.id)]] : null,
      row.game?.objectId ? ["Game", [h("a", { class: "link", href: `#${fmt.gamePath(row.game)}`, text: fmt.gameName(row.game) }), id(fmt.gameSub(row.game))]] : null,
      row.sizeBytes ? ["Size", fmt.bytes(row.sizeBytes)] : null,
    ]),
    rest || description ? detailPanel(null, rest, description) : null,
  );
}
