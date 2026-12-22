/** What is stored, by game instead of by user, and one game up close. */

import { h, fill } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api, getPage } from "/assets/shared/js/api.js";
import { navigate } from "/assets/shared/js/router.js";
import {
  act,
  ago,
  agoAndDay,
  button,
  cover,
  empty,
  facts,
  gallery,
  gameCell,
  meter,
  section,
  segmented,
  shot,
  storageShares,
  toast,
  totals,
  trouble,
  twoLines,
  userCell,
} from "/assets/shared/js/components/ui.js";
import { createTable, fold, searchBox, toolbar } from "/assets/shared/js/components/table.js";
import { loadSaves, savesTable } from "/assets/admin/js/views/saves.js";

const SORT = "storage";
const STORES = { steam: "Steam", epic: "Epic Games", launchbox: "LaunchBox" };
/* The stores the server can ask for a game's name and cover. */
const NAMED_BY = ["steam", "epic"];

const storeName = (shop) => STORES[shop] ?? fmt.label(shop);

export default {
  title: "Games",

  create(ctx) {
    const search = searchBox({
      value: ctx.query.q,
      placeholder: "Search game name or ID",
      onSearch: (q) => ctx.setQuery({ q, page: null }),
    });
    const store = segmented({
      label: "Store",
      value: ctx.query.shop,
      options: [{ label: "All stores", value: "" }, ...Object.entries(STORES).map(([value, label]) => ({ label, value }))],
      onChange: (shop) => ctx.setQuery({ shop, page: null }),
    });
    const summary = h("p", { class: "about" });
    /* What a share is a share of: everything, not what the search left. */
    let stored = 0;

    const table = createTable({
      label: "Games",
      key: (row) => fmt.gameSub(row.game),
      columns: COLUMNS,
      onSort: (sort, dir) => ctx.setQuery({ sort, dir, page: null }),
      onPage: (page) => ctx.setQuery({ page }),
      onRow: (row) => navigate(fmt.gamePath(row.game)),
      empty: () =>
        ctx.query.q || ctx.query.shop
          ? empty("No games match", "Try a shorter search or another store.")
          : empty("No games yet", "A game shows up here as soon as something is stored for it."),
    });

    return {
      node: h("div", {}, toolbar(search.node, store.node), summary, table.node),

      async load({ query, signal, changed }) {
        search.set(query.q);
        store.set(query.shop);
        const sort = query.sort ?? SORT;
        const dir = query.dir ?? "desc";
        const narrowed = Boolean(query.q || query.shop);
        const [page, all] = await Promise.all([
          getPage("/admin/api/games", { q: query.q, shop: query.shop, sort, dir, page: query.page, perPage: 25 }, { signal }),
          narrowed && changed() ? api.get("/admin/api/games", { perPage: 1 }, { signal }) : null,
        ]);
        if (all || !narrowed) stored = (all ?? page).matchedBytes;

        fill(summary, page.total ? describeAll(page) : null);
        table.update({
          rows: page.rows.map((row) => ({ ...row, sort, share: stored ? row.bytes / stored : 0 })),
          sort,
          dir,
          page,
        });
      },
    };
  },
};

/** "27 games, 15.6 GB", how many have no name, and what can be done about it. */
function describeAll(page) {
  const text = `${fmt.plural(page.total, "game")}, ${fmt.bytes(page.matchedBytes)}`;
  if (!page.unnamed) return text;
  return [
    `${text}. ${fmt.number(page.unnamed)} ${page.unnamed === 1 ? "has" : "have"} no name. `,
    h("a", { class: "link dim", href: "#/schedule?task=refresh-metadata", text: "Refresh game metadata" }),
    " asks the stores again.",
  ];
}

const COLUMNS = [
  {
    key: "name",
    label: "Game",
    sortable: true,
    min: 220,
    render: (row) => gameCell(row.game, { sub: fmt.isGameNamed(row.game) ? undefined : unnamed(row.game) }),
  },
  { key: "players", label: "Players", sortable: true, num: true, width: 96, drop: 3, render: (row) => fmt.number(row.players) },
  { key: "cloudSaves", label: "Cloud saves", num: true, width: 112, drop: 4, render: (row) => fmt.number(row.cloudSaves) },
  { key: "backups", label: "Backups", num: true, width: 96, drop: 5, render: (row) => fmt.number(row.backups) },
  {
    key: "share",
    label: "Share of storage",
    width: 164,
    drop: 6,
    render: (row) => meter(row.share, { label: `${fmt.percent(row.share, 1)} of what all games take` }),
  },
  /* Wide enough for "59 minutes ago" below the size. */
  { key: "storage", label: "Storage", sortable: true, num: true, width: 124, tight: 104, render: storedAndMore },
  { key: "playtime", label: "Playtime", sortable: true, num: true, width: 108, drop: 1, render: played },
  { key: "updated", label: "Last activity", sortable: true, width: 124, drop: 2, render: (row) => agoAndDay(row.lastAt) },
];

/** What it takes, and below that what has no column: the value the rows are
 *  sorted by, or how long it was played. */
function storedAndMore(row) {
  const more = {
    players: () => fold("players", fmt.plural(row.players, "player")),
    updated: () => fold("updated", ago(row.lastAt)),
  }[row.sort];
  return twoLines(fmt.bytes(row.bytes), more?.() ?? (row.playtimeSeconds ? fold("playtime", `${fmt.duration(row.playtimeSeconds)} played`) : null));
}

/** In place of the store ID, which is already standing in for the name. */
function unnamed(game) {
  return NAMED_BY.includes(game.shop)
    ? trouble(`${storeName(game.shop)}, no name yet`, "warn", { title: `${storeName(game.shop)} hasn’t given a name for this ID` })
    : trouble(`${storeName(game.shop)}, no name`, "warn", { title: "Names can only be looked up for Steam and Epic games" });
}

function played(row) {
  return row.playtimeSeconds ? fmt.duration(row.playtimeSeconds) : h("span", { class: "faint", text: "none" });
}

/** One game: who plays it, what they stored, the pictures they picked. */
export const game = {
  title: "Game",

  create(ctx) {
    const { shop, objectId } = ctx.params;
    const path = `/admin/api${fmt.gamePath({ shop, objectId })}`;
    const crumbs = [["Games", "/games"]];
    ctx.setHeader({ title: objectId, crumbs });

    const art = slot((of) => cover(of, { large: true }));
    const name = h("h2");
    const about = h("div");
    /* No other store can be asked, so there is nothing to refresh from. */
    const refresh = button("Refresh metadata", {
      icon: "refresh-cw",
      title: "Ask the store for the name and the cover again",
      onclick: async () => {
        const { ok, value } = await act(refresh, () => api.post(`${path}/refresh`), {
          busy: "Refreshing…",
          done: (result) => (result.resolved ? `Name found: ${result.name}` : null),
        });
        if (!ok) return;
        /* A name it had before stays. */
        if (!value.resolved) toast(`${storeName(shop)} gave no name for this ID${value.name ? ", so it keeps the one it had" : ""}`, "bad");
        ctx.refresh();
      },
    });

    const figures = h("div");
    const byType = h("div");
    const players = createTable({
      label: "Players",
      key: (row) => row.user.id,
      columns: PLAYER_COLUMNS,
      onRow: (row) => navigate(fmt.userPath(row.user)),
      empty: empty("Nobody has data for this game", "Players show up here once their launcher syncs a save or playtime for it."),
    });
    const savesNote = h("span");
    const saves = savesTable(ctx, { showGame: false });
    const images = slot((entries) => gallery(...entries.map(shot)));
    const imagesNote = h("span");
    const imagesSection = section({ title: "Custom images", note: imagesNote }, images.node);
    const rail = h("div", { class: "stack" }, section({ title: "Storage by type" }, byType));

    const node = h(
      "div",
      { class: "stack" },
      h(
        "div",
        {},
        h("div", { class: "subject" }, art.node, h("div", {}, name, about), NAMED_BY.includes(shop) ? h("div", { class: "acts" }, refresh) : null),
        figures,
        h("div", { class: "cols" }, section({ title: "Players" }, players.node), rail),
      ),
      section({ title: "Saves", note: savesNote }, saves.node),
    );

    return {
      node,

      async load({ query, signal, changed }) {
        const { sort, dir, page } = query;
        const [detail, list] = await Promise.all([
          changed() ? api.get(path, null, { signal }) : null,
          loadSaves({ sort, dir, page }, { shop, objectId, perPage: 15 }, signal),
        ]);

        savesNote.textContent = list.total ? `${fmt.number(list.total)}, older versions and unfinished uploads included` : "";
        saves.update(list, query);
        if (!detail) return;

        const title = fmt.gameName(detail.game);
        ctx.setHeader({ title, crumbs });
        name.textContent = title;
        art.update(detail.game);
        const last = detail.players.map((row) => row.lastAt).filter(Boolean).sort().at(-1);
        fill(
          about,
          facts(
            [
              ["Store", storeName(shop)],
              ["ID", h("span", { class: "mono wrap-any", text: objectId })],
              last ? ["Last activity", ago(last)] : null,
              fmt.isGameNamed(detail.game) ? null : ["Name", trouble("not known", "warn", { title: "The ID stands in for it" })],
            ],
            { inline: true },
          ),
        );

        const kept = tally(detail);
        const artists = new Set(detail.artwork.map((entry) => entry.userId)).size;
        fill(
          figures,
          totals([
            { label: "Stored", value: fmt.bytes(kept.bytes), sub: kept.text, large: true },
            { label: "Players", value: fmt.number(detail.players.length), sub: activeThisWeek(detail) },
            {
              label: "Playtime",
              value: detail.playtime.seconds ? fmt.duration(detail.playtime.seconds) : "None",
              sub: detail.playtime.days ? `over ${fmt.plural(detail.playtime.days, "day")}` : "never played",
            },
            { label: "Custom images", value: fmt.number(detail.artwork.length), sub: artists ? `picked by ${fmt.plural(artists, "player")}` : "none picked" },
          ]),
        );
        fill(
          byType,
          detail.storage.length
            ? storageShares(detail.storage, { counts: kept.counts })
            : detail.olderVersions
              ? empty("No save in use", "Only older versions are left. They are listed under Saves.")
              : empty("Nothing stored"),
          detail.playtime.days
            ? facts(
                [
                  ["First played", fmt.date(detail.playtime.firstDay)],
                  ["Last played", fmt.date(detail.playtime.lastDay)],
                ],
                { className: "spread ruled" },
              )
            : null,
        );

        players.update({ rows: detail.players });

        const owners = new Map(detail.players.map((row) => [row.user.id, fmt.userName(row.user)]));
        imagesSection.hidden = !detail.artwork.length;
        /* A few fit beside the players. Many would run far past them. */
        const place = detail.artwork.length > RAIL_IMAGES ? node : rail;
        if (imagesSection.parentNode !== place) place.append(imagesSection);
        imagesNote.textContent = detail.artwork.length;
        images.update(
          detail.artwork.map((entry) => ({
            src: entry.url,
            href: entry.url,
            title: fmt.imageKind(entry.kind),
            sub: `${owners.get(entry.userId) ?? entry.userId}, ${entry.source === "upload" ? fmt.bytes(entry.sizeBytes) : "SteamGridDB"}`,
          })),
        );
      },
    };
  },
};

const RAIL_IMAGES = 6;

function activeThisWeek(detail) {
  if (!detail.players.length) return "";
  const since = Date.now() - 7 * 86_400_000;
  return `${fmt.number(detail.players.filter((row) => new Date(row.lastAt) > since).length)} active this week`;
}

const PLAYER_COLUMNS = [
  { key: "user", label: "User", min: 176, render: (row) => userCell(row.user) },
  { key: "storage", label: "Storage", num: true, width: 104, render: storedAndMore },
  { key: "cloud", label: "Cloud saves", num: true, width: 112, drop: 3, render: (row) => fmt.number(row.cloudSaves) },
  { key: "backups", label: "Backups", num: true, width: 96, drop: 4, render: (row) => fmt.number(row.backups) },
  { key: "playtime", label: "Playtime", num: true, width: 104, drop: 1, render: played },
  { key: "last", label: "Last activity", width: 124, drop: 2, render: (row) => agoAndDay(row.lastAt) },
];

/** What the game takes in all, and how many saves that is. */
function tally({ storage, olderVersions: older }) {
  const counts = Object.fromEntries(storage.map((entry) => [entry.key, entry.items]));
  const parts = [
    counts.cloudSaves ? fmt.plural(counts.cloudSaves, "cloud save") : null,
    counts.backups ? fmt.plural(counts.backups, "backup") : null,
    counts.emulationSaves ? fmt.plural(counts.emulationSaves, "emulation save") : null,
  ].filter(Boolean);
  return {
    counts,
    bytes: storage.reduce((total, entry) => total + entry.bytes, 0),
    text: parts.length ? fmt.list(parts) : older ? `no save in use, ${fmt.plural(older, "older version")}` : "no saves",
  };
}

/** A place that is drawn again only for new data: pictures would blink. */
function slot(draw) {
  const node = h("div");
  let drawn;
  return {
    node,
    update(data) {
      const next = JSON.stringify(data);
      if (next === drawn) return;
      drawn = next;
      fill(node, draw(data));
    },
  };
}
