/** What this server holds, what needs someone, and what happened lately. */

import { h, fill } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api } from "/assets/shared/js/api.js";
import { overview as loadOverview } from "/assets/admin/js/store.js";
import { alertList, empty, facts, more, section, segmented, shares, storageShares, totals } from "/assets/shared/js/components/ui.js";
import { byteUnit, dayBars, playtime, treemap } from "/assets/shared/js/components/charts.js";
import { eventFeed } from "/assets/shared/js/components/events.js";

const DAYS = 30;
/* A year of whole weeks, and a day more where the date is behind the server's. */
const YEAR = 372;
const OTHER_CATEGORIES = ["auth", "admin", "system"];
const CATEGORY_NAMES = { sync: "Syncs", auth: "Sign-ins", admin: "Admin", system: "System" };

export default {
  title: "Overview",

  create() {
    const headline = h("div");
    const gamesNote = h("span");
    const map = treemap({ height: 536 });
    const mapEmpty = h("div");
    const attentionNote = h("span");
    const attention = h("div");
    const attentionSection = section({ title: "Needs attention", note: attentionNote }, attention);
    attentionSection.classList.add("first");
    const activity = activityChart();
    const feed = h("div");
    const byType = h("div");
    const topUsers = h("div");
    const launchers = h("div");
    const played = playtime({ caption: "by all users in the last year", everyone: true });
    const earlier = h("p", { class: "hint", style: { marginTop: "16px" }, hidden: true });

    /* Two columns that stack on their own, so neither waits for the other: the
       list of alerts has no fixed length. */
    const node = h(
      "div",
      { class: "stack" },
      h(
        "div",
        {},
        headline,
        h(
          "div",
          { class: "cols merge" },
          h(
            "div",
            { class: "stack" },
            section({ title: "Saves by game", note: gamesNote, actions: more("All games", "/games") }, map.node, mapEmpty),
            activity.node,
            section({ title: "Recent activity", actions: more("Full history", "/events") }, feed),
          ),
          h(
            "div",
            { class: "stack" },
            attentionSection,
            section({ title: "Storage by type", actions: more("Details", "/storage") }, byType),
            section({ title: "Top users", note: "share of quota used", actions: more("All users", "/users?sort=storage&dir=desc") }, topUsers),
            section({ title: "Launcher versions", note: "share of users" }, launchers),
          ),
        ),
      ),
      h("div", {}, played.node, earlier),
    );

    return {
      node,

      async load({ signal }) {
        const [data, trends, games, users, events, heat] = await Promise.all([
          loadOverview(),
          api.get("/admin/api/trends", { days: DAYS }, { signal }),
          api.get("/admin/api/games", { sort: "storage", dir: "desc", perPage: 40 }, { signal }),
          api.get("/admin/api/users", { sort: "storage", dir: "desc", perPage: 5 }, { signal }),
          api.get("/admin/api/events", { perPage: 12 }, { signal }),
          api.get("/admin/api/playtime", { days: YEAR }, { signal }),
        ]);

        fill(headline, figures(data));

        const stored = games.rows.filter((entry) => entry.bytes > 0);
        gamesNote.textContent = stored.length ? `${fmt.bytes(games.matchedBytes)} in ${fmt.plural(games.withBytes, "game")}` : "";
        map.update(stored, {
          bytes: games.matchedBytes - stored.reduce((sum, entry) => sum + entry.bytes, 0),
          names: [],
          count: games.withBytes - stored.length,
        });
        fill(mapEmpty, stored.length ? null : empty("No saves yet", "Games show up here once a launcher uploads its first save."));

        attentionNote.textContent = data.alerts.length || "";
        fill(attention, data.alerts.length ? alertList(data.alerts) : empty("Nothing right now", "Failed tasks, reports, full quotas and stuck uploads show up here."));

        activity.update(trends);
        fill(feed, events.rows.length ? eventFeed(events.rows) : empty("Nothing has happened yet", "Syncs and sign-ins show up here as they arrive."));

        fill(
          byType,
          storageShares(data.storage, {
            counts: {
              cloudSaves: data.cloudSaves.committed,
              backups: data.backups.total,
              emulationSaves: data.emulationSaves.total,
              artwork: data.artwork.uploaded,
              souvenirs: data.souvenirs.total,
              hdScreenshots: data.hdScreenshots.total,
            },
          }),
          facts(
            [
              /* Older versions and unfinished uploads take space too, so there
                 may be nothing to boast about. */
              data.cloudSaves.logicalBytes > data.cloudSaves.bytes
                ? ["Saved by sharing files", fmt.bytes(data.cloudSaves.logicalBytes - data.cloudSaves.bytes)]
                : null,
              ["Database", fmt.bytes(data.server.databaseBytes)],
              ["Quota per user", fmt.quota(data.settings.maxBytesPerUser)],
            ],
            { className: "spread ruled" },
          ),
        );

        fill(
          topUsers,
          users.rows.length
            ? shares(
                users.rows.map((user) => ({
                  label: fmt.userName(user),
                  href: fmt.userPath(user),
                  share: user.quotaRatio,
                  limit: true,
                  instead: user.quotaBytes ? null : "No quota",
                  value: fmt.bytes(user.usedBytes),
                })),
              )
            : empty("No users yet"),
        );

        fill(launchers, ...versions(data.users));
        const inYear = heat.reduce((sum, day) => sum + day.totalSeconds, 0);
        const inAll = data.library.playtimeSeconds;
        played.update({ seconds: inYear, days: heat });
        earlier.hidden = inAll <= inYear;
        earlier.textContent = `${fmt.duration(inAll)} in total, with the years before this one.`;
      },
    };
  },
};

function figures(data) {
  return totals([
    {
      label: "Stored",
      value: fmt.bytes(data.server.storedBytes),
      sub: `plus a ${fmt.bytes(data.server.databaseBytes)} database`,
      href: "/storage",
      large: true,
    },
    {
      label: "Cloud saves",
      value: fmt.number(data.cloudSaves.committed),
      sub: [fmt.plural(data.cloudSaves.files, "file"), data.cloudSaves.pending ? `${fmt.number(data.cloudSaves.pending)} unfinished` : null]
        .filter(Boolean)
        .join(", "),
      href: "/saves?type=cloud",
    },
    {
      label: "Backups and emulation",
      value: fmt.number(data.backups.total + data.emulationSaves.total),
      sub: `${fmt.plural(data.backups.total, "backup")}, ${fmt.plural(data.emulationSaves.total, "emulation save")}`,
      href: "/saves?type=legacy",
    },
    {
      label: "Users",
      value: fmt.number(data.users.total),
      sub: `${fmt.number(data.users.active7d)} active this week, ${fmt.number(data.users.new7d)} new`,
      href: "/users",
    },
  ]);
}

/** Every version players use, and how many haven't said. */
function versions({ launchers, total }) {
  if (!launchers.length) return [empty("No users yet")];
  const silent = launchers.find((entry) => !entry.version)?.users ?? 0;
  return [
    shares(
      launchers.map((entry) => ({
        label: entry.version ?? "Not reported",
        href: entry.version ? `/users?q=${encodeURIComponent(entry.version)}` : null,
        share: total ? entry.users / total : 0,
        value: fmt.plural(entry.users, "user"),
      })),
    ),
    silent
      ? h("p", {
          class: "hint",
          style: { marginTop: "8px" },
          text: `${fmt.plural(silent, "user")} ${silent === 1 ? "hasn’t" : "haven’t"} synced since the server started recording versions.`,
        })
      : null,
  ];
}

/** Thirty days, as a count of events or as bytes uploaded. */
function activityChart() {
  let show = "events";
  let days = [];

  const note = h("span");
  const bars = dayBars({ label: "Activity per day" });
  const key = h(
    "div",
    { class: "key" },
    h("span", {}, h("i"), "Syncs"),
    h("span", { class: "b" }, h("i"), "Sign-ins, admin and system"),
  );
  const pick = segmented({
    label: "What the chart shows",
    value: show,
    small: true,
    options: [
      { label: "Events", value: "events" },
      { label: "Uploaded", value: "bytes" },
    ],
    onChange: (value) => {
      show = value;
      draw();
    },
  });

  const sum = (read) => days.reduce((total, day) => total + read(day), 0);
  const rest = (day) => OTHER_CATEGORIES.reduce((total, category) => total + (day[category] ?? 0), 0);

  function draw() {
    const events = show === "events";
    note.textContent = events
      ? fmt.plural(sum((day) => (day.sync ?? 0) + rest(day)), "event")
      : `${fmt.bytes(sum((day) => day.bytes ?? 0))} uploaded`;
    /* Keeps its room, so switching moves nothing below. */
    key.style.visibility = events ? "" : "hidden";

    bars.update(
      days.map((day) => ({
        day: day.day,
        a: events ? (day.sync ?? 0) : (day.bytes ?? 0),
        b: events ? rest(day) : 0,
        tip: [
          fmt.weekday(day.day),
          [
            ...["sync", ...OTHER_CATEGORIES].filter((category) => day[category]).map((category) => [CATEGORY_NAMES[category], fmt.number(day[category])]),
            ["Uploaded", fmt.bytes(day.bytes ?? 0)],
          ],
        ],
      })),
      events ? { format: fmt.number } : { format: fmt.bytes, axis: (value) => (value ? fmt.bytes(value) : "0"), unitFor: byteUnit },
    );
  }

  return {
    node: section({ title: `Last ${DAYS} days`, note, actions: pick.node }, bars.node, key),

    update(trends) {
      /* The server leaves out days on which nothing happened. A chart without
         them would hide the quiet ones, so they go back in. Its days are UTC. */
      const known = new Map(trends.series.map((entry) => [entry.day, entry]));
      const today = Date.now();
      days = Array.from({ length: trends.days }, (_, index) => {
        const day = new Date(today - (trends.days - 1 - index) * 86_400_000).toISOString().slice(0, 10);
        return known.get(day) ?? { day };
      });
      draw();
    },
  };
}
