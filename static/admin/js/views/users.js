/** Everyone who has signed in to this server. */

import { h } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api, getPage } from "/assets/shared/js/api.js";
import { navigate } from "/assets/shared/js/router.js";
import { act, ago, agoAndDay, button, empty, iconButton, meter, segmented, trouble, twoLines, userCell } from "/assets/shared/js/components/ui.js";
import { createTable, fold, searchBox, toolbar } from "/assets/shared/js/components/table.js";

const SORT = "lastSeen";

export default {
  title: "Users",

  create(ctx) {
    const search = searchBox({
      value: ctx.query.q,
      placeholder: "Search name, ID or launcher version",
      onSearch: (q) => ctx.setQuery({ q, page: null }),
    });
    const status = segmented({
      label: "Status",
      value: ctx.query.status,
      options: [
        { label: "All", value: "" },
        { label: "Active", value: "active" },
        { label: "Blocked", value: "blocked" },
      ],
      onChange: (value) => ctx.setQuery({ status: value, page: null }),
    });

    const table = createTable({
      label: "Users",
      columns: columns(ctx),
      onSort: (sort, dir) => ctx.setQuery({ sort, dir, page: null }),
      onPage: (page) => ctx.setQuery({ page }),
      onRow: (row) => navigate(fmt.userPath(row)),
      empty: () =>
        ctx.query.q || ctx.query.status
          ? empty("Nobody matches", "Try a shorter search or another status.")
          : empty("No users yet", "An account appears the first time a launcher syncs with this server."),
    });

    return {
      node: h("div", {}, toolbar(search.node, status.node), table.node),

      async load({ query, signal }) {
        search.set(query.q);
        status.set(query.status);
        const sort = query.sort ?? SORT;
        const dir = query.dir ?? "desc";
        const page = await getPage(
          "/admin/api/users",
          { q: query.q, status: query.status, sort, dir, page: query.page, perPage: 25 },
          { signal },
        );
        table.update({ rows: page.rows.map((row) => ({ ...row, sort })), sort, dir, page });
      },
    };
  },
};

/** What has no column goes below the storage: the value the rows are sorted
 *  by, or the playtime. */
function belowStorage(row) {
  const played = row.playtimeSeconds ? fold("playtime", `${fmt.duration(row.playtimeSeconds)} played`) : null;
  if (row.sort === "cloudSaves") return fold("cloudSaves", fmt.plural(row.counts.cloudSaves, "cloud save"), played);
  if (row.sort === "backups") return fold("backups", fmt.plural(row.counts.backups, "backup"));
  return played;
}

function columns(ctx) {
  return [
    {
      key: "name",
      label: "User",
      sortable: true,
      min: 220,
      tight: 136,
      render: (row) =>
        userCell(row, {
          sub: [
            fold("lastSeen", row.isBlocked ? trouble("Blocked", "bad") : ago(row.lastSeenAt), row.username ? `@${row.username}` : row.id),
            row.launcherVersion ? fold("launcher", `, Hydra ${row.launcherVersion}`) : null,
          ],
          about: [
            row.username ? `@${row.username}` : row.id,
            row.launcherVersion ? `Hydra ${row.launcherVersion}` : null,
            `last seen ${fmt.relative(row.lastSeenAt)}`,
          ]
            .filter(Boolean)
            .join(", "),
        }),
    },
    {
      key: "storage",
      label: "Storage",
      sortable: true,
      width: 192,
      tight: 92,
      /* A quota of someone's own is the exception, so it is the one named. */
      render: (row) =>
        h(
          "div",
          { class: "two" },
          h(
            "div",
            { class: "row", style: { gap: "12px" } },
            row.quotaBytes ? meter(row.quotaRatio, { small: true, limit: true, label: `${fmt.percent(row.quotaRatio)} of ${fmt.bytes(row.quotaBytes)}` }) : null,
            h("span", { class: "nowrap", text: fmt.bytes(row.usedBytes) }),
          ),
          row.limits?.customised
            ? h("span", { text: row.quotaBytes ? `of ${fmt.bytes(row.quotaBytes)}, own limits` : "No quota, own limits" })
            : null,
          belowStorage(row),
        ),
    },
    {
      key: "cloudSaves",
      label: "Cloud saves",
      sortable: true,
      num: true,
      width: 118,
      drop: 1,
      render: (row) =>
        twoLines(fmt.number(row.counts.cloudSaves), row.counts.retainedCloudSaves ? `${fmt.number(row.counts.retainedCloudSaves)} older` : null),
    },
    {
      key: "backups",
      label: "Backups",
      sortable: true,
      num: true,
      width: 98,
      drop: 4,
      render: (row) =>
        twoLines(fmt.number(row.counts.backups), row.counts.emulationSaves ? fold("emulation", `${fmt.number(row.counts.emulationSaves)} emulation`) : null),
    },
    { key: "emulation", label: "Emulation", num: true, width: 88, drop: 6, render: (row) => fmt.number(row.counts.emulationSaves) },
    { key: "playtime", label: "Playtime", sortable: true, num: true, width: 98, drop: 3, render: (row) => fmt.duration(row.playtimeSeconds) },
    /* Not sortable: sorting it as text would put v10 before v9. */
    {
      key: "launcher",
      label: "Launcher",
      width: 76,
      drop: 5,
      render: (row) => row.launcherVersion ?? h("span", { class: "faint", text: "unknown" }),
    },
    {
      key: "lastSeen",
      label: "Last seen",
      sortable: true,
      width: 136,
      drop: 2,
      render: (row) => (row.isBlocked ? h("div", { class: "two" }, trouble("Blocked", "bad"), h("span", {}, ago(row.lastSeenAt))) : agoAndDay(row.lastSeenAt)),
    },
    {
      key: "actions",
      label: "",
      className: "actions",
      width: 92,
      render: (row) => {
        const onclick = async (event) => {
          const blocked = !row.isBlocked;
          const { ok } = await act(event.currentTarget, () => api.post(`/admin/api/users/${encodeURIComponent(row.id)}/block`, { blocked }), {
            done: `${fmt.userName(row)} ${blocked ? "is blocked" : "can sync again"}`,
          });
          if (ok) ctx.refresh();
        };
        return row.isBlocked
          ? button("Unblock", { small: true, act: "block", onclick })
          : iconButton("ban", "Block", { small: true, danger: true, act: "block", onclick });
      },
    },
  ];
}
