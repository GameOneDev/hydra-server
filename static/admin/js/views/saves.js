/**
 * Every stored save, of every user and all three kinds.
 *
 * `savesTable` is exported so the user and game screens show the same rows
 * with the same actions, narrowed to one owner or one game.
 */

import { h } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api, download, getPage } from "/assets/shared/js/api.js";
import {
  act,
  ago,
  agoAndDay,
  confirm,
  empty,
  facts,
  gameCell,
  iconButton,
  openDrawer,
  saveKind,
  segmented,
  trouble,
  twoLines,
  userCell,
} from "/assets/shared/js/components/ui.js";
import { createTable, fold, searchBox, simpleTable, toolbar } from "/assets/shared/js/components/table.js";

const SORT = "updated";
const KINDS = [
  ["cloud", "cloud save"],
  ["legacy", "backup"],
  ["emulation", "emulation save"],
];

export default {
  title: "Saves",

  create(ctx) {
    const search = searchBox({
      value: ctx.query.q,
      placeholder: "Search game, user, device or label",
      onSearch: (q) => ctx.setQuery({ q, page: null }),
    });
    const type = segmented({
      label: "Kind",
      value: ctx.query.type,
      options: [
        { label: "All", value: "" },
        { label: "Cloud saves", value: "cloud" },
        { label: "Backups", value: "legacy" },
        { label: "Emulation", value: "emulation" },
      ],
      onChange: (value) => ctx.setQuery({ type: value, page: null }),
    });
    const state = segmented({
      label: "State",
      value: ctx.query.state,
      options: [
        { label: "Any state", value: "" },
        { label: "Unfinished", value: "pending", title: "Uploads that never completed" },
        { label: "Older versions", value: "superseded", title: "Replaced by a newer save and kept" },
      ],
      onChange: (value) => ctx.setQuery({ state: value, page: null }),
    });
    const summary = h("p", { class: "about" });
    const table = savesTable(ctx);

    return {
      node: h("div", {}, toolbar(search.node, type.node, state.node), summary, table.node),

      async load({ query, signal }) {
        search.set(query.q);
        type.set(query.type);
        state.set(query.state);
        const page = await loadSaves(query, {}, signal);
        summary.textContent = page.total ? describeAll(page, query) : "";
        table.update(page, query);
      },
    };
  },
};

/** "16.7 GB in 238 cloud saves (12.0 GB) and 162 backups (4.70 GB), older
 *  versions and unfinished uploads included" */
function describeAll(page, query) {
  const found = page.byKind.filter((entry) => entry.items);
  const kinds = KINDS.map(([kind, name]) => {
    const entry = found.find((candidate) => candidate.kind === kind);
    if (!entry) return null;
    return found.length > 1 ? `${fmt.plural(entry.items, name)} (${fmt.bytes(entry.bytes)})` : fmt.plural(entry.items, name);
  }).filter(Boolean);
  const extra = query.state ? "" : ", older versions and unfinished uploads included";
  return `${fmt.bytes(page.matchedBytes)} in ${fmt.list(kinds)}${extra}`;
}

/** The page the address asks for. `scope` narrows it: `{ userId }`. */
export function loadSaves(query, scope = {}, signal) {
  return getPage(
    "/admin/api/saves",
    {
      type: query.type,
      state: query.state,
      userId: query.userId,
      q: query.q,
      sort: query.sort ?? SORT,
      dir: query.dir ?? "desc",
      page: query.page,
      perPage: 25,
      ...scope,
    },
    { signal },
  );
}

/**
 * The rows and what can be done to them. Leave out the column that would say
 * the same on every row: `showUser` on a user's screen, `showGame` on a game's.
 */
export function savesTable(ctx, { showUser = true, showGame = true } = {}) {
  const table = createTable({
    label: "Saves",
    onSort: (sort, dir) => ctx.setQuery({ sort, dir, page: null }),
    onPage: (page) => ctx.setQuery({ page }),
    expand: { inline: true, label: "Files", can: (row) => row.kind === "cloud", load: fileList },
    empty: () =>
      ["q", "type", "state"].some((key) => ctx.query[key])
        ? empty("No saves match", "Try a shorter search or fewer filters.")
        : empty("No saves yet", "They show up here once a launcher uploads one."),
    columns: [
      {
        key: "game",
        label: showGame ? "Game" : "Save",
        sortable: showGame,
        /* Room for the owner and the device next to the cover. */
        min: showUser && showGame ? 244 : 208,
        tight: 116,
        render: (row) => {
          /* The device goes first, so with a name there is one before it. */
          const name = fmt.userName(row.user);
          const from = [row.hostname, row.detail].filter(Boolean).join(", ");
          const more = h(
            "span",
            { class: "cut", title: [from, showUser ? name : null].filter(Boolean).join(", ") },
            from ? fold("device", from) : null,
            showUser ? fold("user", from ? `, ${name}` : name) : null,
          );
          return showGame
            ? gameCell(row.game, { sub: describe(row), more, fallback: row.kind === "emulation" ? "memory-stick" : undefined })
            : twoLines(h("span", { title: saveKind(row) }, describe(row)), null, { more });
        },
      },
      showUser ? { key: "user", label: "User", sortable: true, width: 176, drop: 2, render: (row) => userCell(row.user) } : null,
      {
        key: "size",
        label: "Size",
        sortable: true,
        num: true,
        width: showUser ? 124 : 112,
        tight: 108,
        render: (row) => twoLines(fmt.bytes(row.sizeBytes), fold("updated", ago(row.at), row.fileCount ? fmt.plural(row.fileCount, "file") : null)),
      },
      {
        key: "device",
        label: "Device",
        width: 148,
        drop: 3,
        render: (row) =>
          row.hostname || row.detail || row.platform
            ? twoLines(row.hostname || "Unnamed", row.detail || fmt.platform(row.platform), { title: row.hostname })
            : h("span", { class: "faint", text: "Unknown" }),
      },
      { key: "updated", label: "Updated", sortable: true, width: showUser ? 124 : 120, drop: 1, render: (row) => agoAndDay(row.at) },
      { key: "actions", label: "", className: "actions", width: 96, render: (row, { toggle }) => actions(row, ctx, toggle) },
    ].filter(Boolean),
  });

  return {
    node: table.node,
    update: (page, query) => table.update({ rows: page.rows, sort: query.sort ?? SORT, dir: query.dir ?? "desc", page }),
  };
}

/** What it is. An upload that never finished says so in colour. */
function describe(row) {
  if (row.state !== "pending") return saveKind(row);
  return h("span", {}, `${saveKind(row)}, `, h("span", { class: "warn", text: "unfinished" }));
}

const PATHS = { cloud: "cloud-saves", legacy: "artifacts", emulation: "emulation-saves" };
const pathOf = (row) => `/admin/api/${PATHS[row.kind]}/${encodeURIComponent(row.id)}`;

function actions(row, ctx, toggle) {
  return [
    toggle("list"),
    row.kind === "cloud"
      ? iconButton("info", "Details", { small: true, onclick: (event) => act(event.currentTarget, () => showSnapshot(row.id, ctx)) })
      : null,
    row.kind !== "cloud" && row.state !== "pending"
      ? iconButton("download", "Download", { small: true, onclick: () => download(`${pathOf(row)}/download`) })
      : null,
    row.kind === "legacy"
      ? iconButton("snowflake", row.isFrozen ? "Unfreeze: no longer one to keep" : "Freeze: mark it as one to keep", {
          small: true,
          pressed: Boolean(row.isFrozen),
          onclick: async (event) => {
            const frozen = !row.isFrozen;
            const { ok } = await act(event.currentTarget, () => api.post(`${pathOf(row)}/freeze`, { frozen }), {
              done: frozen ? "Backup frozen" : "Backup unfrozen",
            });
            if (ok) ctx.refresh();
          },
        })
      : null,
    iconButton("trash-2", "Delete", { small: true, danger: true, onclick: (event) => remove(row, ctx, event.currentTarget) }),
  ];
}

/** What is lost, which depends on what it is. The list comes in pages, so it
 *  can't say whether another save of the same game is left. */
function warning(row) {
  const name = fmt.saveName(row);
  const size = fmt.bytes(row.sizeBytes);
  if (row.state === "pending") {
    return `This upload for ${name} hasn’t finished, so there is nothing in it to restore. The owner’s other saves stay.`;
  }
  if (row.state === "superseded") {
    return `This is an older version of ${name}, ${size}. No launcher syncs it, but its owner can no longer go back to it.`;
  }
  if (row.kind === "cloud") {
    return `This is the current cloud save for ${name}. The launcher uploads it again on the next sync, if the player still has it.`;
  }
  return `${size} for ${name} will be gone from this server. This can’t be undone.`;
}

async function remove(row, ctx, control) {
  const sure = await confirm({
    title: { pending: "Delete this upload?", superseded: "Delete this older version?" }[row.state] ?? "Delete this save?",
    body: warning(row),
    confirmLabel: "Delete",
    danger: true,
  });
  if (!sure) return;

  /* An upload can finish between the list and the click. The server is told
     what the question was about, so it doesn't delete anything else. */
  const path = row.state === "pending" ? `${pathOf(row)}?state=pending` : pathOf(row);
  const { ok, error } = await act(control, () => api.del(path), {
    done: (result) => `Deleted, ${fmt.bytes(result?.freedBytes ?? row.sizeBytes)} freed`,
  });
  /* Gone or finished in the meantime: the row is out of date. */
  if (ok || [404, 409].includes(error?.status)) ctx.refresh();
}

/** The files of a cloud save, under its row. */
async function fileList(row) {
  const files = await api.get(`${pathOf(row)}/files`);
  if (!files.length) return h("p", { class: "small faint", text: "This save has no files." });

  return simpleTable({
    label: `Files of ${fmt.gameName(row.game)}`,
    rows: files,
    compact: true,
    columns: [
      {
        key: "path",
        label: "File",
        min: 240,
        render: (file) => {
          /* The name first: it is what tells one from the next. */
          return twoLines(file.relativePath, file.rawPath, { title: `${file.rawPath}/${file.relativePath}` });
        },
      },
      {
        key: "size",
        label: "Size",
        num: true,
        width: 156,
        tight: 108,
        render: (file) =>
          file.stored ? twoLines(fmt.bytes(file.sizeBytes), fold("modified", ago(file.lastModifiedAt))) : trouble("Missing", "bad", { title: "The server has no data for this file, so it can’t be restored" }),
      },
      { key: "modified", label: "Modified", width: 176, drop: 1, render: (file) => h("span", { class: "dim", text: fmt.dateTime(file.lastModifiedAt) }) },
      { key: "hash", label: "Hash", width: 120, drop: 2, render: (file) => h("span", { class: "mono faint", title: file.hash, text: fmt.shortHash(file.hash) }) },
      {
        key: "actions",
        label: "",
        className: "actions",
        width: 40,
        render: (file) =>
          file.stored
            ? iconButton("download", "Download this file", { small: true, onclick: () => download(`${pathOf(row)}/files/${file.hash}/download?path=${encodeURIComponent(file.relativePath)}`) })
            : null,
      },
    ],
  });
}

/** Everything the launcher recorded with a cloud save. */
async function showSnapshot(id, ctx) {
  const save = await api.get(`/admin/api/cloud-saves/${encodeURIComponent(id)}`);
  if (!ctx.here) return;
  const paths = save.customPathRawPaths ?? [];
  const states = { committed: "In use", pending: "Unfinished upload", superseded: "Older version" };

  openDrawer({
    title: fmt.gameName(save.game),
    subtitle: `Cloud save v${save.version}`,
    body: h(
      "div",
      { class: "stack tight" },
      /* On their own screen it would lead to where one already is. */
      userCell(save.user, { link: ctx.params.id !== save.user?.id }),
      facts([
        ["State", states[save.status] ?? fmt.label(save.status)],
        ["Size", `${fmt.bytes(save.sizeBytes)} in ${fmt.plural(save.fileCount, "file")}`],
        ["Uploaded from", [save.hostname || "Unknown device", fmt.platform(save.platform)].filter(Boolean).join(", ")],
        ["Created", fmt.dateTime(save.createdAt)],
        ["Updated", fmt.dateTime(save.updatedAt)],
        ["Game", h("span", { class: "mono", text: fmt.gameSub(save.game) })],
        ["Custom paths", paths.length ? paths.map((path) => h("div", { class: "mono", text: path })) : "None"],
        ["Hash", h("span", { class: "mono", text: save.aggregateHash })],
      ]),
      h("div", {}, h("h3", { style: { marginBottom: "8px" }, text: "Variants" }), h("pre", { class: "code mono", text: JSON.stringify(save.variants, null, 2) })),
    ),
  });
}
