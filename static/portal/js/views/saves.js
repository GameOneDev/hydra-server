/** Your saves: look inside them, download them, delete the ones you don't want. */

import { fill, h } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api, download } from "/assets/shared/js/api.js";
import {
  act,
  ago,
  agoAndDay,
  confirm,
  cover,
  empty,
  facts,
  gameCell,
  iconButton,
  saveKind,
  segmented,
  trouble,
  twoLines,
} from "/assets/shared/js/components/ui.js";
import { createTable, fold, searchBox, simpleTable, toolbar } from "/assets/shared/js/components/table.js";

const SORT = "updated";
const ORDER = {
  game: (a, b) => fmt.gameName(a.game).localeCompare(fmt.gameName(b.game), "en"),
  size: (a, b) => a.sizeBytes - b.sizeBytes,
  updated: (a, b) => new Date(a.at) - new Date(b.at),
};

export default {
  title: "Saves",

  create(ctx) {
    const search = searchBox({
      value: ctx.query.q,
      placeholder: "Search game, device or label",
      onSearch: (q) => ctx.setQuery({ q }),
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
      onChange: (value) => ctx.setQuery({ type: value }),
    });
    const summary = h("p", { class: "about" });
    const table = savesTable(ctx, {
      empty: () =>
        ctx.query.q || ctx.query.type
          ? empty("No saves match", "Try a shorter search or another kind.")
          : empty("No saves here yet", "Turn on cloud saves in the launcher and they’ll appear here."),
    });
    let saves = [];

    return {
      node: h("div", {}, toolbar(search.node, type.node), summary, table.node),

      async load({ query, signal, changed }) {
        search.set(query.q);
        type.set(query.type);
        /* They all come at once, so narrowing and sorting ask for nothing. */
        if (changed()) saves = await api.get("/portal/api/saves", null, { signal });
        const rows = saves.filter((save) => (!query.type || save.kind === query.type) && matches(save, query.q));
        summary.textContent = describeAll(rows);
        table.update(rows, query, saves);
      },
    };
  },
};

/** The saves of one game: where its picture on the Overview leads. */
export const game = {
  title: "Saves",

  create(ctx) {
    const { shop, objectId } = ctx.params;
    const art = h("div");
    const name = h("h2");
    const summary = h("div");
    const table = savesTable(ctx, {
      showGame: false,
      empty: () => empty("No saves for this game", "They were deleted, or the launcher hasn’t uploaded one yet."),
    });
    let saves = [];
    let shown = "";

    return {
      node: h(
        "div",
        {},
        h(
          "div",
          { class: "subject" },
          art,
          h("div", {}, name, summary),
          h("div", { class: "acts" }, h("a", { class: "btn", href: "#/saves", text: "All saves" })),
        ),
        table.node,
      ),

      async load({ query, signal, changed }) {
        if (changed()) {
          const all = await api.get("/portal/api/saves", null, { signal });
          saves = all.filter((save) => save.game.shop === shop && save.game.objectId === objectId);
        }
        /* Once its last save is deleted, nothing says what the game is called:
           keep what was there. */
        const about = saves[0]?.game ?? (shown ? null : { shop, objectId });
        if (about && JSON.stringify(about) !== shown) {
          shown = JSON.stringify(about);
          name.textContent = fmt.gameName(about);
          fill(art, cover(about, { large: true, fallback: about.shop === "emulation" ? "memory-stick" : undefined }));
          ctx.setHeader({ title: fmt.gameName(about) });
        }
        fill(
          summary,
          facts(
            [
              ["Stored", saves.length ? describeAll(saves) : "Nothing"],
              ["ID", h("span", { class: "mono", text: `${shop}/${objectId}` })],
            ],
            { inline: true },
          ),
        );
        table.update(saves, query, saves);
      },
    };
  },
};

function matches(save, search) {
  if (!search) return true;
  const text = [fmt.gameName(save.game), save.hostname, saveKind(save), save.detail].join("\n").toLowerCase();
  return search.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

const isOlder = (save) => save.kind === "cloud" && save.state === "superseded";

/* What a size can be counted for. An upload that never finished takes nothing
   worth showing, and an older cloud save shares most of its files with the one
   in use: added up, they would come to more than is stored. */
export const inUse = (save) => save.state !== "pending" && !isOlder(save);

/** "2.87 GB in 22 cloud saves and 14 backups, plus 3 older versions" */
function describeAll(saves) {
  const kept = saves.filter(inUse);
  const kinds = [
    ["cloud", "cloud save"],
    ["legacy", "backup"],
    ["emulation", "emulation save"],
  ]
    .map(([kind, name]) => [kept.filter((save) => save.kind === kind).length, name])
    .filter(([items]) => items)
    .map(([items, name]) => fmt.plural(items, name));
  const older = saves.filter(isOlder).length;
  const unfinished = saves.filter((save) => save.state === "pending").length;
  const extra = fmt.list([older ? fmt.plural(older, "older version") : null, unfinished ? fmt.plural(unfinished, "unfinished upload") : null].filter(Boolean));

  if (!kept.length) return extra;
  return `${fmt.bytes(kept.reduce((sum, save) => sum + save.sizeBytes, 0))} in ${fmt.list(kinds)}${extra ? `, plus ${extra}` : ""}`;
}

/** What each game takes, largest first: `{ game, bytes }`. */
export function bySize(saves) {
  const games = new Map();
  for (const save of saves) {
    if (!inUse(save) || !save.game?.objectId) continue;
    const path = fmt.gamePath(save.game);
    const entry = games.get(path) ?? { game: save.game, bytes: 0 };
    entry.bytes += save.sizeBytes;
    games.set(path, entry);
  }
  return [...games.values()].sort((a, b) => b.bytes - a.bytes);
}

function savesTable(ctx, { showGame = true, empty: nothing }) {
  /* Every save, also those a search left out. */
  let all = [];
  const table = createTable({
    label: "Your saves",
    /* Three tables on the server, each with ids of its own. */
    key: (row) => `${row.kind}/${row.id}`,
    onSort: (sort, dir) => ctx.setQuery({ sort, dir }),
    expand: { inline: true, label: "Files", can: (row) => row.kind === "cloud", load: fileList },
    empty: nothing,
    columns: [
      {
        key: "game",
        label: showGame ? "Game" : "Save",
        sortable: showGame,
        min: 208,
        tight: 140,
        render: (row) => {
          const from = [row.hostname, row.detail || fmt.platform(row.platform)].filter(Boolean).join(", ");
          const more = from ? fold("device", from) : null;
          return showGame
            ? gameCell(row.game, { link: false, sub: describe(row), more, fallback: row.kind === "emulation" ? "memory-stick" : undefined })
            : twoLines(describe(row), null, { more });
        },
      },
      {
        key: "size",
        label: "Size",
        sortable: true,
        num: true,
        width: 112,
        tight: 108,
        render: (row) => twoLines(fmt.bytes(row.sizeBytes), fold("updated", ago(row.at), row.fileCount ? fmt.plural(row.fileCount, "file") : null)),
      },
      {
        key: "device",
        label: "Device",
        width: 156,
        drop: 1,
        render: (row) =>
          row.hostname || row.detail || row.platform
            ? twoLines(row.hostname || "Unnamed", row.detail || fmt.platform(row.platform), { title: row.hostname })
            : h("span", { class: "faint", text: "Unknown" }),
      },
      { key: "updated", label: "Updated", sortable: true, width: 128, drop: 2, render: (row) => agoAndDay(row.at) },
      { key: "actions", label: "", className: "actions", width: 72, render: (row, { toggle }) => actions(row, ctx, toggle, () => all) },
    ],
  });

  return {
    node: table.node,
    /** `rows` to show, out of `known`. */
    update(rows, query, known) {
      all = known;
      const sort = ORDER[query.sort] ? query.sort : SORT;
      const dir = query.dir === "asc" ? "asc" : "desc";
      const order = ORDER[sort];
      table.update({ rows: rows.toSorted((a, b) => (dir === "asc" ? order(a, b) : order(b, a))), sort, dir });
    },
  };
}

/** What it is. An upload that never finished says so in colour. */
function describe(row) {
  if (row.state !== "pending") return saveKind(row);
  return h("span", {}, `${saveKind(row)}, `, h("span", { class: "warn", text: "unfinished" }));
}

const PATHS = { cloud: "cloud-saves", legacy: "backups", emulation: "emulation-saves" };
const pathOf = (row) => `/portal/api/${PATHS[row.kind]}/${encodeURIComponent(row.id)}`;

function actions(row, ctx, toggle, known) {
  return [
    toggle("list"),
    row.kind !== "cloud" && row.state !== "pending"
      ? iconButton("download", "Download", { small: true, onclick: () => download(`${pathOf(row)}/download`) })
      : null,
    iconButton("trash-2", "Delete", { small: true, danger: true, onclick: (event) => remove(row, ctx, event.currentTarget, known()) }),
  ];
}

/** What is lost, which depends on what it is and on what stays of `known`. */
function warning(row, known) {
  const name = fmt.saveName(row);
  const size = fmt.bytes(row.sizeBytes);
  if (row.state === "pending") {
    return `This upload for ${name} hasn’t finished, so there is nothing in it to restore. Your other saves stay.`;
  }
  if (row.state === "superseded") {
    const others = known.filter((save) => save.kind === row.kind && save.id !== row.id && save.state !== "pending" && sameGame(save, row));
    if (!row.game?.objectId) return `This is an older version of ${name}, ${size}. You can no longer go back to it.`;
    if (!others.length) return `This is the last cloud save for ${name} on this server, ${size}. This can’t be undone.`;
    return others.some((save) => save.state !== "superseded")
      ? `This is an older version of your ${name} save, ${size}. The save in use stays, but you can no longer go back to this one.`
      : `This is an older version of your ${name} save, ${size}. No save in use is left here, only other older versions, and you can no longer go back to this one.`;
  }
  if (row.kind === "cloud") {
    return `Your cloud save for ${name} is removed from this server. The launcher uploads it again the next time you play, but if your computer no longer has the files, it is gone.`;
  }
  return `${size} for ${name} is removed from this server. This can’t be undone.`;
}

const sameGame = (a, b) => a.game?.shop === b.game?.shop && a.game?.objectId === b.game?.objectId;

async function remove(row, ctx, control, known) {
  const sure = await confirm({
    title: { pending: "Delete this upload?", superseded: "Delete this older version?" }[row.state] ?? "Delete this save?",
    body: warning(row, known),
    confirmLabel: "Delete",
    danger: true,
  });
  if (!sure) return;

  /* An upload can finish between the list and the click. The server is told
     what the question was about, so it doesn't delete anything else. */
  const path = row.state === "pending" ? `${pathOf(row)}?state=pending` : pathOf(row);
  const { ok, error } = await act(control, () => api.del(path), {
    /* Files another save still uses stay, so it can be nothing. */
    done: ({ freedBytes }) => (freedBytes > 0 ? `Deleted, ${fmt.bytes(freedBytes)} freed` : "Deleted"),
  });
  /* Gone or finished in the meantime: the row is out of date. */
  if (ok || [404, 409].includes(error?.status)) ctx.refresh();
}

/** The files of a cloud save, under its row, each to download on its own. */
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
        min: 140,
        render: (file) =>
          h("span", {
            class: "cut",
            style: { display: "block" },
            title: `${file.rawPath}/${file.relativePath}`,
            text: file.relativePath,
          }),
      },
      {
        key: "size",
        label: "Size",
        num: true,
        width: 124,
        render: (file) =>
          file.stored
            ? twoLines(fmt.bytes(file.sizeBytes), fold("modified", ago(file.lastModifiedAt)))
            : trouble("Missing", "bad", { title: "The server has no data for this file, so it can’t be restored" }),
      },
      { key: "modified", label: "Modified", width: 184, drop: 1, render: (file) => h("span", { class: "dim", text: fmt.dateTime(file.lastModifiedAt) }) },
      {
        key: "actions",
        label: "",
        className: "actions",
        width: 40,
        render: (file) =>
          file.stored
            ? iconButton("download", "Download this file", {
                small: true,
                onclick: () => download(`${pathOf(row)}/files/${encodeURIComponent(file.hash)}/download?path=${encodeURIComponent(file.relativePath)}`),
              })
            : null,
      },
    ],
  });
}
