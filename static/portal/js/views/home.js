/** How much of your space is used, by which games, and what synced lately. */

import { fill, h } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api } from "/assets/shared/js/api.js";
import { deviceList, empty, facts, meter, notice, quotaTone, section, storageShares, trouble } from "/assets/shared/js/components/ui.js";
import { playtime, treemap, zoomBand } from "/assets/shared/js/components/charts.js";
import { eventFeed } from "/assets/shared/js/components/events.js";
import { bySize } from "/assets/portal/js/views/saves.js";

export default {
  title: "Overview",

  create() {
    const full = h("div");
    const used = h("b");
    const limit = h("span");
    const left = h("span");
    const blocks = h("div");
    const band = zoomBand("Your games");
    const map = treemap({ height: 340, most: 14 });
    const mapEmpty = h("div");
    const byType = h("div");
    const devicesNote = h("span");
    const devices = h("div");
    const activity = h("div");
    /* The figure is everything ever reported, the blocks are one year. */
    const played = playtime({ caption: "in total" });
    const notPlayed = section(
      { title: "Playtime" },
      empty("Nothing played yet", "The time you spend in games shows up here, a block for each day."),
    );

    const node = h(
      "div",
      { class: "stack" },
      h(
        "div",
        { class: "cols" },
        h(
          "section",
          { "aria-label": "Your space" },
          full,
          h("div", { class: "quota" }, used, limit, left),
          blocks,
          band.node,
          map.node,
          mapEmpty,
        ),
        section({ title: "Storage by type" }, byType),
      ),
      h("div", { class: "cols" }, section({ title: "Recent activity" }, activity), section({ title: "Your devices", note: devicesNote }, devices)),
      played.node,
      notPlayed,
    );

    return {
      node,

      async load({ signal }) {
        const [overview, saves, days] = await Promise.all([
          api.get("/portal/api/overview", null, { signal }),
          api.get("/portal/api/saves", null, { signal }),
          api.get("/portal/api/playtime", null, { signal }),
        ]);

        const { usedBytes, quotaBytes, quotaRatio, counts } = overview;
        const limited = quotaBytes > 0;
        used.textContent = fmt.bytes(usedBytes);
        limit.textContent = limited ? `of ${fmt.bytes(quotaBytes)}, ${fmt.percent(quotaRatio)} used` : "stored here";
        fill(left, room(overview));
        fill(full, limited && quotaRatio >= 1 ? fullNotice() : null);
        fill(blocks, limited ? meter(quotaRatio, { wide: true, limit: true, label: `${fmt.percent(quotaRatio, 1)} of your space is used` }) : null);
        band.update(quotaRatio);

        const { items, rest } = picture(saves, overview);
        band.node.hidden = !limited || !items.length;
        map.node.hidden = !items.length;
        map.update(items, rest);
        fill(
          mapEmpty,
          items.length
            ? null
            : saves.length
              ? empty(...NO_GAMES[saves.some((save) => save.game?.objectId) ? "older" : "none"], h("a", { class: "btn small", href: "#/saves", text: "Your saves" }))
              : empty("No saves here yet", "Turn on cloud saves in the launcher and they’ll appear here."),
        );

        const older = saves.filter((save) => save.kind === "cloud" && save.state === "superseded").length;
        fill(
          byType,
          storageShares(overview.storage, { counts }),
          facts(
            [
              older ? ["Older versions", `${fmt.plural(older, "cloud save")} kept`] : null,
              ["Achievements", h("a", { class: "link", href: "#/library", text: fmt.plural(counts.achievementGames, "game") })],
              overview.launcherVersion ? ["Launcher", `Hydra ${overview.launcherVersion}`] : null,
            ],
            { className: "spread ruled" },
          ),
        );

        devicesNote.textContent = overview.devices.length ? `${fmt.number(overview.devices.length)} seen` : "";
        fill(
          devices,
          overview.devices.length
            ? deviceList(overview.devices)
            : empty("Nothing synced yet", "Sync a game in the launcher and the computer shows up here."),
        );

        /* A game's own screen lists its saves. Without any there is none. */
        const kept = new Set(saves.filter((save) => save.game?.objectId).map((save) => fmt.gamePath(save.game)));
        const gameHref = (game) => (kept.has(fmt.gamePath(game)) ? `#${fmt.gamePath(game)}` : null);
        fill(
          activity,
          overview.activity.length
            ? eventFeed(overview.activity.map(toPlayer), { withActor: false, gameHref })
            : empty("Nothing has happened yet", "Uploads show up here as your launcher sends them."),
        );

        played.node.hidden = !overview.playtimeSeconds;
        notPlayed.hidden = !played.node.hidden;
        played.update({ seconds: overview.playtimeSeconds, days });
      },
    };
  },
};

/** What is left of the quota, in the colour of the meter under it. */
function room({ usedBytes, quotaBytes, quotaRatio }) {
  if (!quotaBytes) return "No limit";
  const left = quotaRatio >= 1 ? "Full" : `${fmt.bytes(quotaBytes - usedBytes)} left`;
  const tone = quotaTone(quotaRatio);
  return tone ? trouble(left, tone) : left;
}

function fullNotice() {
  const node = notice({
    tone: "bad",
    title: "Your space is full",
    detail: "New saves are refused until you delete something here or whoever runs this server gives you more room.",
    action: h("a", { class: "btn small", href: "#/saves?sort=size&dir=desc", text: "Largest saves" }),
  });
  node.style.marginBottom = "24px";
  return node;
}

/* Why there are saves and still no game to draw. */
const NO_GAMES = {
  older: ["No save in use", "Only older versions and unfinished uploads are here."],
  none: ["No game to show", "None of your saves here belongs to a single game."],
};

/** What the treemap shows: the games, and next to them everything else. That is
 *  what is left of the space in use, not a sum: saves can share files. */
function picture(saves, overview) {
  const items = bySize(saves);
  const bytes = Math.max(0, overview.usedBytes - items.reduce((sum, item) => sum + item.bytes, 0));
  const images = overview.storage.some((entry) => ["artwork", "souvenirs", "hdScreenshots"].includes(entry.key) && entry.bytes);
  const names = [
    images ? "images and screenshots" : null,
    saves.some((save) => save.kind === "cloud" && save.state === "superseded") ? "older versions" : null,
    saves.some((save) => !save.game?.objectId) ? "saves of no single game" : null,
  ].filter(Boolean);
  return { items, rest: { bytes, names, label: bytes ? "Everything else" : null } };
}

// ---------------------------------------------------------------- activity

/** The server's line about it, which was written for the operator: without the
 *  player's own name in front, and a report names whose souvenir it was. */
function toPlayer(event) {
  if (event.kind === "souvenir.reported") return { ...event, summary: event.summary.replace(/^A souvenir/, "One of your souvenirs") };
  const name = `${fmt.userName(event.user)} `;
  if (!event.summary.startsWith(name)) return event;
  const rest = event.summary.slice(name.length);
  return { ...event, summary: rest.charAt(0).toUpperCase() + rest.slice(1) };
}
