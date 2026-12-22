/** One account: what it stores, where it syncs from, and what can be done to it. */

import { h, fill } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api } from "/assets/shared/js/api.js";
import { navigate } from "/assets/shared/js/router.js";
import {
  act,
  ago,
  agoAndDay,
  avatar,
  button,
  confirm,
  copyField,
  deviceList,
  empty,
  facts,
  field,
  gallery,
  gameCell,
  meter,
  more,
  openModal,
  section,
  segmented,
  shot,
  storageShares,
  tabs,
  trouble,
  twoLines,
  withUnit,
} from "/assets/shared/js/components/ui.js";
import { playtime, treemap, zoomBand } from "/assets/shared/js/components/charts.js";
import { createTable, fold, toolbar } from "/assets/shared/js/components/table.js";
import { eventFeed } from "/assets/shared/js/components/events.js";
import { loadSaves, savesTable } from "/assets/admin/js/views/saves.js";

const GB = 2 ** 30;
const SAVES_PER_PAGE = 15;
const ACHIEVEMENTS_PER_PAGE = 25;
const EVENTS = 50;
/* A year of whole weeks, which is what the grid of days can hold, and a day
   more where the date is behind the server's. */
const DAYS = 372;

export default {
  title: "User",

  create(ctx) {
    const { id } = ctx.params;
    const path = `/admin/api/users/${encodeURIComponent(id)}`;

    const subject = subjectHeader(ctx, path);
    const storage = storageSection();
    const contents = contentTabs(ctx, id);
    const byType = h("div");
    const devicesNote = h("span");
    const devices = h("div");
    const limits = limitsForm(ctx, path);
    const removal = deleteSection(ctx, path);
    ctx.guard(() => limits.dirty);
    const played = playtime({ caption: "in the last year" });
    const earlier = h("p", { class: "hint", style: { marginTop: "16px" }, hidden: true });

    const node = h(
      "div",
      {},
      subject.node,
      h(
        "div",
        { class: "stack" },
        h(
          "div",
          { class: "cols" },
          h("div", { class: "stack" }, storage.node, contents.node),
          h(
            "div",
            { class: "stack" },
            section({ title: "Storage by type" }, byType),
            section({ title: "Devices", note: devicesNote }, devices),
            limits.node,
            removal.node,
          ),
        ),
        h("div", {}, played.node, earlier),
      ),
    );

    function show({ detail, library, days, everything }) {
      const { user } = detail;
      subject.update(user);
      storage.update(detail);
      contents.update({ library, everything });
      fill(byType, storageShares(user.storage, { counts: user.counts }), alsoKept(user, everything));
      devicesNote.textContent = detail.devices.length ? `${fmt.number(detail.devices.length)} seen` : "";
      fill(
        devices,
        detail.devices.length ? deviceList(detail.devices) : empty("No uploads yet", "Devices show up here once this user syncs something."),
      );
      limits.update(user.limits);
      removal.update({ user, library });

      const inYear = days.reduce((sum, day) => sum + day.totalSeconds, 0);
      played.update({ seconds: inYear, days });
      earlier.hidden = user.playtimeSeconds <= inYear;
      earlier.textContent = `${fmt.duration(user.playtimeSeconds)} in total, with the years before this one.`;
    }

    return {
      node,

      async load({ query, signal, reason }) {
        const [account] = await Promise.all([
          /* Another tab, sort or page changes nothing about the account. */
          reason === "query" ? null : readAccount(id, path, signal),
          contents.load(query, signal),
        ]);
        if (account) show(account);
        contents.show(query);
      },
    };
  },
};

async function readAccount(id, path, signal) {
  const [detail, library, days, everything] = await Promise.all([
    api.get(path, null, { signal }),
    api.get(`${path}/library`, null, { signal }),
    api.get("/admin/api/playtime", { days: DAYS, userId: id }, { signal }),
    /* For how many saves there are, whatever the tab is narrowed to. */
    loadSaves({}, { userId: id, perPage: 1 }, signal),
  ]);
  return { detail, library, days, everything };
}

/** Runs `draw` only for data it hasn't drawn yet: a picture drawn again blinks. */
function whenChanged(draw) {
  let drawn;
  return (data) => {
    const next = JSON.stringify(data);
    if (next === drawn) return;
    drawn = next;
    draw(data);
  };
}

// ----------------------------------------------------------------- header

function subjectHeader(ctx, path) {
  const picture = h("div");
  const name = h("h2");
  const strip = h("div");
  let user = null;

  const link = button("Portal link", {
    icon: "link-2",
    onclick: async () => {
      const { ok, value } = await act(link, () => api.post(`${path}/portal-link`));
      if (ok && ctx.here) portalLink(user, value);
    },
  });
  const block = button("Block", {
    icon: "ban",
    onclick: async () => {
      const blocked = !user.isBlocked;
      const { ok } = await act(block, () => api.post(`${path}/block`, { blocked }), {
        done: `${fmt.userName(user)} ${blocked ? "is blocked" : "can sync again"}`,
      });
      if (ok) ctx.refresh();
    },
  });

  const drawPicture = whenChanged((next) => fill(picture, avatar(next, { large: true })));
  const drawName = whenChanged(([title, username]) => {
    ctx.setHeader({ title, crumbs: [["Users", "/users"]] });
    fill(name, title, username ? h("span", { text: `@${username}` }) : null);
  });

  return {
    node: h("div", { class: "subject" }, picture, h("div", {}, name, strip), h("div", { class: "acts" }, link, block)),

    update(next) {
      user = next;
      drawPicture({ id: user.id, displayName: user.displayName, profileImageUrl: user.profileImageUrl });
      drawName([fmt.userName(user), user.username]);
      fill(
        strip,
        facts(
          [
            ["Status", user.isBlocked ? trouble("Blocked", "bad") : "Active"],
            ["Launcher", user.launcherVersion ?? "unknown"],
            ["First seen", h("span", { title: fmt.dateTime(user.createdAt), text: fmt.date(user.createdAt) })],
            ["Last seen", h("span", { title: fmt.dateTime(user.lastSeenAt) }, ago(user.lastSeenAt), `, ${fmt.day(user.lastSeenAt)}`)],
            ["ID", h("span", { class: "mono", text: user.id })],
          ],
          { inline: true },
        ),
      );
      block.querySelector(".label-text").textContent = user.isBlocked ? "Unblock" : "Block";
      link.disabled = user.isBlocked;
      link.title = user.isBlocked
        ? "A blocked user can’t sign in to the portal"
        : "Create a short-lived link that signs this user in to their own portal";
      block.title = user.isBlocked ? "Let this user sync again" : "A blocked user keeps their data but can’t sync";
    },
  };
}

function portalLink(user, link) {
  const minutes = Math.round(link.expiresInSeconds / 60);
  const until = fmt.clock(Date.now() + link.expiresInSeconds * 1000);
  openModal({
    title: "Portal sign-in link",
    body: [
      h("p", {
        text: `Send this to ${fmt.userName(user)}. It signs them in to their own portal and expires in ${fmt.plural(minutes, "minute")}, at ${until}.`,
      }),
      copyField(link.url, { label: "Copy link", name: "Portal sign-in link" }),
    ],
    actions: (close) => [button("Done", { onclick: close })],
  });
}

// ---------------------------------------------------------------- storage

const sum = (entries) => entries.reduce((total, entry) => total + entry.bytes, 0);

/** How full the account is, and the games that fill it. */
function storageSection() {
  const figure = h("div", { class: "quota" });
  const gauge = h("div", { style: { display: "grid" } });
  const band = zoomBand("Largest games");
  const map = treemap({ height: 240, most: 9 });
  const none = h("div");

  return {
    node: h("section", { "aria-label": "Storage used" }, figure, gauge, band.node, map.node, none),

    update({ user, games }) {
      const { usedBytes, quotaBytes, quotaRatio, storage, counts } = user;
      const limited = quotaBytes > 0;
      const stored = games.filter((entry) => entry.bytes > 0);
      const used = `${fmt.percent(quotaRatio, quotaRatio > 0 && quotaRatio < 0.1 ? 1 : 0)} used`;

      fill(
        figure,
        h("b", { text: fmt.bytes(usedBytes) }),
        h("span", { text: limited ? `of ${fmt.bytes(quotaBytes)}` : "stored, no quota" }),
        /* Without a quota there is no meter and no band to carry this label. */
        limited ? h("span", { text: used }) : h("span", { class: "small faint", text: stored.length ? "Largest games" : "" }),
      );
      fill(gauge, limited ? meter(quotaRatio, { wide: true, limit: true, label: used }) : null);
      band.node.hidden = !limited || !stored.length;
      band.update(quotaRatio);

      /* The server lists at most a dozen games, and only their cloud saves
         and backups. The rest of the account is named, not guessed at. */
      const has = (...keys) => storage.some((entry) => keys.includes(entry.key) && entry.bytes > 0);
      const names = [
        stored.length >= 12 ? "other games" : null,
        has("emulationSaves") ? "emulation saves" : null,
        has("artwork", "souvenirs", "hdScreenshots") ? "images" : null,
        counts.retainedCloudSaves ? "older versions" : null,
      ].filter(Boolean);
      map.update(stored, { bytes: Math.max(0, usedBytes - sum(stored)), names, label: "Everything else" });
      fill(
        none,
        stored.length
          ? null
          : counts.retainedCloudSaves
            ? empty("No save in use", "What is left of this user’s games are older versions. They are listed under Saves.")
            : empty("No games yet", "Games show up here once a launcher uploads a cloud save or a backup."),
      );
    },
  };
}

/** The saves the counts by type leave out, or null when they cover them all. */
function alsoKept({ counts }, everything) {
  const cloud = everything.byKind.find((entry) => entry.kind === "cloud")?.items ?? 0;
  const older = counts.retainedCloudSaves;
  const unfinished = cloud - counts.cloudSaves - older;
  const parts = [
    older ? `${fmt.plural(older, "older version")} of cloud saves` : null,
    unfinished > 0 ? fmt.plural(unfinished, "unfinished upload") : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return h("p", {
    class: "hint",
    style: { marginTop: "8px" },
    text: `${parts.join(" and ")} ${older + unfinished === 1 ? "is" : "are"} kept as well.`,
  });
}

// ------------------------------------------------------------------- tabs

const TABS = [
  { id: "saves", label: "Saves" },
  { id: "achievements", label: "Achievements" },
  { id: "images", label: "Images" },
  { id: "sharing", label: "Sharing and sources" },
  { id: "activity", label: "Activity" },
];

const tabOf = (query) => (TABS.some(({ id }) => id === query.tab) ? query.tab : TABS[0].id);

/**
 * The collections of the account, one at a time.
 *
 * Every tab is built once and stays, so coming back to one finds it as it was.
 * A tab has `node` and `show(query)`; one that reads from the server when it
 * is opened also has `load(query, signal)`, and gets the answer in `show`.
 */
function contentTabs(ctx, id) {
  const views = {
    saves: savesTab(ctx, id),
    achievements: achievementsTab(ctx),
    images: imagesTab(),
    sharing: sharingTab(),
    activity: activityTab(id),
  };

  const bar = tabs({
    label: "What this user keeps here",
    items: TABS,
    active: tabOf(ctx.query),
    /* Sort, page and filters belong to the tab that is being left. */
    onSelect: (tab) => ctx.setQuery({ tab: tab === TABS[0].id ? null : tab, sort: null, dir: null, page: null, type: null, state: null }),
  });

  const problem = h("div", { hidden: true });
  const panel = h("div", { role: "tabpanel" }, ...Object.values(views).map((view) => view.node), problem);
  let shown = null;
  let answer = null;

  const showProblem = (error) => {
    const again = button("Try again", {
      onclick: async () => {
        await ctx.refresh();
        /* The button is gone by now, one way or the other. */
        bar.node.querySelector('[aria-selected="true"]').focus({ preventScroll: true });
      },
    });
    fill(problem, empty("This tab didn’t load", error.message, again));
  };

  return {
    node: h("section", { "aria-label": "Contents" }, bar.node, panel),

    update({ library, everything }) {
      bar.count("saves", everything.total);
      bar.count("achievements", library.achievements.length);
      bar.count("images", library.artwork.length + library.souvenirs.length);
      bar.count("sharing", library.shares.length + library.downloadSources.length);
      views.saves.update({ everything });
      views.achievements.update(library);
      views.images.update(library);
      views.sharing.update(library);
    },

    async load(query, signal) {
      try {
        answer = await views[tabOf(query)].load?.(query, signal);
      } catch (error) {
        /* The account around the tab is still worth showing. */
        if (error.name === "AbortError" || error.status === 401) throw error;
        answer = error;
      }
    },

    show(query) {
      const tab = tabOf(query);
      const failed = answer instanceof Error;
      bar.set(tab);
      /* A tab that is open keeps what it shows, and the failure becomes a
         message. One that fails to open says so in its place. */
      if (failed && shown === tab) throw answer;
      panel.setAttribute("aria-label", TABS.find((entry) => entry.id === tab).label);
      if (failed) showProblem(answer);
      else views[tab].show(query, answer);
      problem.hidden = !failed;
      for (const [key, view] of Object.entries(views)) view.node.hidden = failed || key !== tab;
      shown = failed ? null : tab;
    },
  };
}

function savesTab(ctx, id) {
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
  const matches = h("p", { class: "about push" });
  const table = savesTable(ctx, { showUser: false });
  let total = 0;

  return {
    node: h("div", { style: { paddingTop: "16px" } }, toolbar(type.node, state.node, matches), table.node),

    update({ everything }) {
      total = everything.total;
    },

    async load(query, signal) {
      return loadSaves(query, { userId: id, perPage: SAVES_PER_PAGE }, signal);
    },

    show(query, page) {
      type.set(query.type);
      state.set(query.state);
      table.update(page, query);
      /* The pager counts what matches, the tab counts them all. */
      matches.textContent = query.type || query.state ? `${fmt.number(page.total)} of ${fmt.number(total)}` : "";
    },
  };
}

function achievementsTab(ctx) {
  let rows = [];
  const table = createTable({
    label: "Achievements",
    key: (row) => row.remoteGameId,
    onPage: (page) => ctx.setQuery({ page }),
    empty: empty("No achievements yet", "They show up here once a launcher syncs them."),
    columns: [
      {
        key: "game",
        label: "Game",
        min: 240,
        /* Where these came from: the launcher imported the game from Steam,
           rather than the player adding it in Hydra. */
        render: (row) =>
          gameCell(row.game, { unknown: true, sub: row.hasActiveSteamImport ? `${fmt.gameSub(row.game)}, Steam import` : undefined }),
      },
      {
        key: "unlocked",
        label: "Unlocked",
        width: 96,
        render: (row) => twoLines(`${fmt.number(row.unlocked)} of ${fmt.number(row.total)}`, fold("synced", ago(row.updatedAt))),
      },
      { key: "share", label: "", title: "Share unlocked", width: 164, drop: 2, render: (row) => meter(row.total ? row.unlocked / row.total : 0) },
      { key: "synced", label: "Synced", width: 124, drop: 1, render: (row) => agoAndDay(row.updatedAt) },
    ],
  });

  return {
    node: table.node,

    update(library) {
      rows = library.achievements;
    },

    /* The library arrives whole. Someone who imported their Steam account can
       have hundreds of games in it, so it is shown in pages all the same. */
    show(query) {
      const pageCount = Math.max(1, Math.ceil(rows.length / ACHIEVEMENTS_PER_PAGE));
      const page = Math.min(pageCount, Math.max(1, Math.floor(Number(query.page)) || 1));
      const from = (page - 1) * ACHIEVEMENTS_PER_PAGE;
      table.update({
        rows: rows.slice(from, from + ACHIEVEMENTS_PER_PAGE),
        page: { page, pageCount, perPage: ACHIEVEMENTS_PER_PAGE, total: rows.length },
      });
    },
  };
}

function imagesTab() {
  const node = h("div", { class: "stack", style: { paddingTop: "16px" } });

  return {
    node,
    show() {},
    update: whenChanged(({ artwork, souvenirs }) => {
      if (!artwork.length && !souvenirs.length) {
        fill(node, empty("No images yet", "Custom covers and achievement souvenirs show up here."));
        return;
      }
      fill(
        node,
        artwork.length ? section({ title: "Custom images", note: fmt.number(artwork.length) }, gallery(...artwork.map(artworkShot))) : null,
        souvenirs.length
          ? section({ title: "Achievement souvenirs", note: fmt.number(souvenirs.length) }, gallery(...souvenirs.map(souvenirShot)))
          : null,
      );
    }),
  };
}

function artworkShot(entry) {
  return shot({
    src: entry.url,
    href: entry.url,
    title: `${fmt.imageKind(entry.kind)}, ${entry.source === "upload" ? "uploaded" : "SteamGridDB"}`,
    sub: lines(gameLink(entry.game), [entry.sizeBytes ? `${fmt.bytes(entry.sizeBytes)}, ` : null, ago(entry.updatedAt)]),
  });
}

function souvenirShot(entry) {
  const others = entry.achievementCount - 1;
  return shot({
    src: entry.url,
    href: entry.url,
    title: `${entry.primaryAchievementName || "Unnamed achievement"}${others > 0 ? ` and ${fmt.number(others)} more` : ""}`,
    sub: lines(
      gameLink(entry.game),
      `${entry.visibility === "PRIVATE" ? "Hidden" : "Public"}, ${fmt.plural(entry.likes, "like")}`,
      [entry.sizeBytes ? `${fmt.bytes(entry.sizeBytes)}, ` : null, ago(entry.capturedAt)],
      entry.reports
        ? h("a", { class: "link", href: "#/reports", title: "Decide what happens to it" }, trouble(fmt.plural(entry.reports, "report")))
        : null,
    ),
  });
}

const lines = (...content) => content.filter(Boolean).map((line) => h("span", { class: "cut", style: { display: "block" } }, line));

const gameLink = (game) =>
  game?.objectId
    ? h("a", { class: "link dim", href: `#${fmt.gamePath(game)}`, text: fmt.gameName(game) })
    : h("span", { class: "faint", text: "No game" });

function sharingTab() {
  const shares = createTable({
    label: "Shared backups",
    empty: empty("No shared backups", "Backups this user sent to someone else show up here."),
    columns: [
      { key: "game", label: "Game", min: 208, render: (row) => gameCell(row.game, { sub: row.label || undefined }) },
      {
        key: "with",
        label: "Shared with",
        width: 176,
        tight: 104,
        render: (row) =>
          twoLines(
            row.recipientName
              ? h("a", { class: "link", href: `#${fmt.userPath({ id: row.recipientUserId })}`, title: row.recipientName, text: row.recipientName })
              : h("span", { class: "mono", title: row.recipientUserId, text: row.recipientUserId }),
            fold("when", ago(row.createdAt)),
          ),
      },
      { key: "size", label: "Size", num: true, width: 124, tight: 84, render: (row) => fmt.bytes(row.sizeBytes) },
      { key: "when", label: "Shared", width: 124, drop: 1, render: (row) => agoAndDay(row.createdAt) },
    ],
  });
  const sources = createTable({
    label: "Download sources",
    empty: empty("No download sources", "Sources this user added in the launcher show up here."),
    columns: [
      { key: "name", label: "Name", width: 208, tight: 128, render: (row) => twoLines(row.name || "Unnamed", fold("added", ago(row.createdAt)), { title: row.name }) },
      { key: "url", label: "Address", min: 208, render: (row) => clipped(row.url, "mono dim") },
      { key: "added", label: "Added", width: 124, drop: 1, render: (row) => agoAndDay(row.createdAt) },
    ],
  });

  return {
    node: h(
      "div",
      { class: "stack", style: { paddingTop: "16px" } },
      section({ title: "Shared backups" }, shares.node),
      section({ title: "Download sources" }, sources.node),
    ),
    show() {},
    update(library) {
      shares.update({ rows: library.shares });
      sources.update({ rows: library.downloadSources });
    },
  };
}

const clipped = (text, className = "") => h("span", { class: `cut ${className}`.trim(), style: { display: "block" }, title: text, text });

function activityTab(id) {
  /* What others did to this account, like reporting a picture, is in here too
     and would read as this user's own doing. */
  const attributed = (event) =>
    event.actor?.startsWith("user:") && event.actor !== `user:${id}` ? { ...event, summary: `${event.summary}, by another user` } : event;

  const note = h("p", { class: "about" });
  const feed = h("div");

  return {
    node: h(
      "div",
      { style: { paddingTop: "12px" } },
      h("div", { class: "row", style: { marginBottom: "4px" } }, note, h("div", { class: "push" }, more("Open in history", `/events?userId=${encodeURIComponent(id)}`))),
      feed,
    ),

    load: (query, signal) => api.get("/admin/api/events", { userId: id, perPage: EVENTS }, { signal }),

    show(query, events) {
      note.textContent =
        events.total > events.rows.length
          ? `The latest ${fmt.number(events.rows.length)} of ${fmt.plural(events.total, "event")}`
          : events.total
            ? fmt.plural(events.total, "event")
            : "";
      fill(
        feed,
        events.rows.length
          ? eventFeed(events.rows.map(attributed), { withActor: false })
          : empty("Nothing recorded yet", "Syncs, sign-ins and changes to this account show up here."),
      );
    },
  };
}

// ----------------------------------------------------------------- limits

/**
 * This account's exceptions to the server's settings.
 *
 * Every limit has a server-wide value already. The only question asked about
 * each is whether this user follows it.
 */
function limitsForm(ctx, path) {
  const quota = limit({
    label: "Storage quota",
    unit: "GB",
    input: h("input", { class: "input", type: "number", required: true, min: "0", max: String(2 ** 23), step: "any" }),
    toText: (bytes) => {
      const size = bytes / GB;
      return String(Number(size >= 1 ? size.toFixed(2) : size.toPrecision(3)));
    },
    toValue: (text) => Math.round(Number(text) * GB),
    explain: (bytes) => `${bytes ? `Server value is ${fmt.bytes(bytes)}` : "The server has no quota"}. 0 means no limit.`,
  });
  const backups = limit({
    label: "Backups per game",
    input: h("input", { class: "input", type: "number", required: true, min: "1", max: String(2 ** 32 - 1), step: "1" }),
    toText: String,
    toValue: Number,
    explain: (count) => `Server value is ${fmt.number(count)}. At the limit, the next backup of that game is refused.`,
  });
  const replaced = limit({
    label: "Replaced saves",
    input: h(
      "select",
      { class: "select" },
      h("option", { value: "delete", text: "Delete the older version" }),
      h("option", { value: "keep", text: "Keep the older version" }),
    ),
    toText: (deletes) => (deletes ? "delete" : "keep"),
    toValue: (text) => text === "delete",
    explain: (deletes) =>
      `The server ${deletes ? "deletes" : "keeps"} them. Kept versions stay listed under Saves and in the user’s portal.`,
  });
  const all = [quota, backups, replaced];

  const save = button("Save limits", { kind: "primary" });
  save.type = "submit";
  const follow = button("Follow the server", {
    title: "Drop every limit of this user’s own",
    onclick: async () => {
      const { ok } = await act(follow, () => api.put(`${path}/limits`, {}), { done: "Back on the server’s limits" });
      if (!ok) return;
      for (const each of all) each.follow();
      ctx.refresh();
    },
  });

  const submit = async (event) => {
    event.preventDefault();
    const sent = all.map((each) => each.state());
    const values = all.map((each) => each.value());
    const [maxBytesPerUser, backupsPerGameLimit, autoDeleteSaves] = values;
    const body = { maxBytesPerUser, backupsPerGameLimit, autoDeleteSaves };
    const { ok } = await act(save, () => api.put(`${path}/limits`, body), { done: "Limits saved, in force now" });
    if (!ok) return;
    all.forEach((each, index) => each.saved(sent[index], values[index]));
    ctx.refresh();
  };

  return {
    get dirty() {
      return all.some((each) => each.dirty);
    },

    node: h(
      "form",
      { class: "panel", "aria-label": "Limits", onsubmit: submit },
      h("h2", { text: "Limits" }),
      h("div", { class: "fields" }, ...all.map((each) => each.node)),
      h("div", { class: "form-actions" }, save, follow),
    ),

    update({ overrides, defaults, customised }) {
      quota.adopt(overrides.maxBytesPerUser, defaults.maxBytesPerUser);
      backups.adopt(overrides.backupsPerGameLimit, defaults.backupsPerGameLimit);
      replaced.adopt(overrides.autoDeleteSaves, defaults.autoDeleteSaves);
      if (!customised && document.activeElement === follow) save.focus({ preventScroll: true });
      follow.hidden = !customised;
    },
  };
}

/**
 * One limit: the server's value, or this user's own.
 *
 * Works like `bound` in ui.js, for a choice and a value together: `adopt`
 * takes what the server has, and leaves alone what was changed here and isn't
 * saved yet. `value()` is what to send, null for "follow the server".
 */
function limit({ label, unit, input, toText, toValue, explain }) {
  const hint = h("span");
  /* What the server has, as it reads in the box, and the exact value it was
     written from: 0.33 GB in the box may be a round number of megabytes. */
  let base = { own: false, text: "" };
  let exact = null;
  let standard = "";
  let own = false;
  let mine = null;

  const show = (next) => {
    own = next.own;
    input.value = next.text;
    input.disabled = !own;
    choice.set(own ? "own" : "server");
  };
  const choice = segmented({
    label: `Who decides: ${label.toLowerCase()}`,
    small: true,
    options: [
      { label: "Server", value: "server", title: "Use the server’s value" },
      { label: "Own", value: "own", title: "Set a value for this user" },
    ],
    onChange: (value) => {
      if ((value === "own") === own) return;
      if (own) mine = input.value;
      show(own ? { own: false, text: standard } : { own: true, text: mine ?? standard });
      if (own) input.focus();
    },
  });
  const state = () => ({ own, text: input.value });
  const changed = () => own !== base.own || (own && input.value !== base.text);

  return {
    node: field(label, unit ? withUnit(input, unit) : input, hint, { end: choice.node }),
    state,

    adopt(override, serverValue) {
      const keep = changed();
      standard = toText(serverValue);
      base = { own: override !== null, text: toText(override ?? serverValue) };
      exact = override;
      hint.textContent = explain(serverValue);
      if (keep) {
        if (!own) input.value = standard;
        return;
      }
      mine = base.own ? base.text : null;
      show(base);
    },

    value() {
      if (!own) return null;
      return changed() ? toValue(input.value) : exact;
    },

    get dirty() {
      return changed();
    },

    /** What was sent is what the server has now. The next save may come before
     *  it has said so itself. */
    saved(sent, value) {
      base = sent;
      exact = value;
    },

    follow() {
      base = { own: false, text: standard };
      exact = null;
      mine = null;
      show(base);
    },
  };
}

// ----------------------------------------------------------------- delete

function deleteSection(ctx, path) {
  let account = null;

  const some = button("Choose data…", { small: true, onclick: () => purgeDialog(ctx, path, account) });
  const everything = button("Delete user…", {
    small: true,
    kind: "danger",
    onclick: async () => {
      const { user } = account;
      const sure = await confirm({
        title: `Delete ${fmt.userName(user)}?`,
        body: `Everything this account stores here, ${fmt.bytes(user.usedBytes)} of saves, backups and images, is deleted. They can sign in again afterwards and start fresh.`,
        confirmLabel: "Delete everything",
        danger: true,
      });
      if (!sure) return;
      const { ok } = await act(everything, () => api.del(path), {
        busy: "Deleting…",
        done: (result) => `User deleted, ${fmt.bytes(result.freedBytes)} freed`,
      });
      if (!ok) return;
      /* Whoever has gone on to another screen stays there, and that screen may
         still show the user. */
      if (!ctx.here) return ctx.refresh();
      ctx.refreshChrome();
      ctx.guard(() => false);
      /* Back must not lead to an account that is gone. */
      navigate("/users", { replace: true });
    },
  });

  return {
    node: section(
      { title: "Delete" },
      h(
        "ul",
        { class: "choices" },
        choice("Selected data", "Keeps the account and history. The launcher re-uploads what it still has.", some),
        choice("This user", "Removes the account and every byte it stores here.", everything),
      ),
    ),
    update(next) {
      account = next;
    },
  };
}

const choice = (title, detail, control) => h("li", {}, h("div", {}, h("b", { text: title }), h("p", { text: detail })), control);

/** Everything that can go without the account, and how much there is of it. */
function purgeChoices({ user, library }) {
  const stored = (key) => {
    const bytes = user.storage.find((entry) => entry.key === key)?.bytes;
    return bytes ? fmt.bytes(bytes) : null;
  };
  const count = (items, name) => (items.length ? fmt.plural(items.length, name) : null);

  return [
    ["cloudSaves", "Cloud saves, older versions included", stored("cloudSaves")],
    ["backups", "Save backups", stored("backups")],
    ["emulationSaves", "Emulation saves", stored("emulationSaves")],
    ["artwork", "Custom images", stored("artwork") ?? count(library.artwork, "image")],
    ["souvenirs", "Achievement souvenirs", stored("souvenirs")],
    ["hdScreenshots", "HD screenshots", stored("hdScreenshots")],
    ["achievements", "Achievements", count(library.achievements, "game")],
    ["playtime", "Playtime history", user.playtimeSeconds ? fmt.duration(user.playtimeSeconds) : null],
    ["downloadSources", "Download sources", count(library.downloadSources, "source")],
    ["shares", "Shares they created", count(library.shares, "share")],
  ];
}

function purgeDialog(ctx, path, account) {
  const go = button("Delete", { kind: "danger" });
  go.disabled = true;
  const boxes = purgeChoices(account).map(([key, label, amount]) => {
    const input = h("input", { type: "checkbox", value: key, onchange: () => (go.disabled = !boxes.some((box) => box.input.checked)) });
    return {
      input,
      node: h("label", { class: "check" }, input, h("span", { text: label }), h("span", { class: "push small faint", text: amount ?? "none" })),
    };
  });

  openModal({
    title: `Delete data of ${fmt.userName(account.user)}`,
    body: [
      h("p", { text: "The account itself and its history stay. This can’t be undone here, but the launcher uploads again what it still has." }),
      h("div", {}, ...boxes.map((box) => box.node)),
    ],
    actions: (close) => {
      go.addEventListener("click", async () => {
        const categories = boxes.filter((box) => box.input.checked).map((box) => box.input.value);
        const { ok } = await act(go, () => api.post(`${path}/purge`, { categories }), {
          busy: "Deleting…",
          done: (result) => `${fmt.plural(result.purged.length, "kind")} of data deleted, ${fmt.bytes(result.freedBytes)} freed`,
        });
        if (!ok) return;
        close();
        ctx.refresh();
      });
      return [button("Cancel", { onclick: close }), go];
    },
  });
}
