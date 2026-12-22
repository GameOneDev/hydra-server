/** What syncs besides saves: souvenirs, achievements, custom images, shared
 *  backups and download sources. */

import { fill, h } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api } from "/assets/shared/js/api.js";
import { act, ago, agoAndDay, button, confirm, empty, gameCell, iconButton, meter, section, shot, twoLines } from "/assets/shared/js/components/ui.js";
import { createTable, fold } from "/assets/shared/js/components/table.js";

/* The launcher takes a souvenir for every achievement, so there can be
   hundreds. The rest is one click away. */
const SOUVENIRS = 12;
const IMAGES = 6;
const ACHIEVEMENTS = 25;

export default {
  title: "Library",

  create(ctx) {
    const souvenirs = pictures({
      first: SOUVENIRS,
      noun: "souvenir",
      key: (item) => item.id,
      draw: (item) => souvenir(item, ctx),
      nothing: () => empty("No souvenirs yet", "The launcher takes a screenshot when you unlock an achievement."),
    });
    const images = pictures({
      first: IMAGES,
      noun: "image",
      key: (item) => `${fmt.gamePath(item.game)}/${item.kind}`,
      draw: customImage,
      nothing: () => h("p", { class: "hint", text: "Art you pick for a game in the launcher shows up here." }),
    });
    const achievements = achievementsTable();
    const received = sharesTable("Shared with you", "From", "Backups other players share with you show up here.");
    const given = sharesTable("Shared by you", "With", "Backups you share in the launcher show up here.");
    const sources = sourcesTable();
    const counts = { souvenirs: h("span"), achievements: h("span") };

    return {
      node: h(
        "div",
        { class: "stack" },
        section({ title: "Souvenirs", note: counts.souvenirs }, souvenirs.node),
        h(
          "div",
          { class: "cols" },
          section({ title: "Achievements", note: counts.achievements }, achievements.node),
          h(
            "div",
            { class: "stack" },
            section({ title: "Custom images" }, images.node),
            section({ title: "Shared with you" }, received.node),
            section({ title: "Shared by you" }, given.node),
            section({ title: "Download sources", note: "synced across your devices" }, sources.node),
          ),
        ),
      ),

      async load({ signal }) {
        const library = await api.get("/portal/api/library", null, { signal });

        counts.souvenirs.textContent = library.souvenirs.length ? fmt.plural(library.souvenirs.length, "screenshot") : "";
        counts.achievements.textContent = library.achievements.length ? fmt.plural(library.achievements.length, "game") : "";
        souvenirs.update(library.souvenirs);
        images.update(library.artwork);
        achievements.update(library.achievements);
        received.update({ rows: library.sharedWithMe.map(numbered) });
        given.update({ rows: library.sharedOut.map(numbered) });
        sources.update({ rows: library.downloadSources });
      },
    };
  },
};

/* A share has no id of its own. */
const numbered = (row, index) => ({ ...row, id: index });

/** A button for what a list leaves out. */
function moreButton(onclick) {
  const node = button("", { small: true, onclick });
  node.style.marginTop = "20px";
  return {
    node,
    update(hidden, label) {
      node.hidden = !hidden;
      node.querySelector(".label-text").textContent = label;
    },
  };
}

/**
 * A gallery that keeps its pictures: only one that is new or changed is drawn,
 * so deleting one doesn't blink the others. `first` is how many show before
 * "Show all".
 */
function pictures({ first, noun, key, draw, nothing }) {
  const grid = h("div", { class: "gallery" });
  const none = h("div");
  const more = moreButton(() => {
    all = true;
    show();
    /* The button is gone; carry on from the first picture it brought. */
    grid.children[first]?.querySelector("a, button")?.focus({ preventScroll: true });
  });
  let all = false;
  let items = [];
  let drawn = new Map();

  function show() {
    const focused = [...grid.children].findIndex((figure) => figure.contains(document.activeElement));
    const previous = drawn;
    drawn = new Map(
      (all ? items : items.slice(0, first)).map((item) => {
        const id = key(item);
        const data = JSON.stringify(item);
        const old = previous.get(id);
        return [id, old?.data === data ? old : { data, node: draw(item) }];
      }),
    );
    for (const [id, { node }] of previous) if (drawn.get(id)?.node !== node) node.remove();
    [...drawn.values()].forEach(({ node }, index) => {
      if (grid.children[index] !== node) grid.insertBefore(node, grid.children[index] ?? null);
    });

    if (focused >= 0 && !grid.contains(document.activeElement)) {
      const next = grid.children[Math.min(focused, grid.children.length - 1)];
      next?.querySelector("button, a")?.focus({ preventScroll: true });
    }
    more.update(items.length > drawn.size, `Show all ${fmt.plural(items.length, noun)}`);
    grid.hidden = !items.length;
    fill(none, items.length ? null : nothing());
  }

  return {
    node: h("div", {}, grid, more.node, none),
    update(next) {
      items = next;
      show();
    },
  };
}

/** A souvenir: the picture, what it was taken for, and a way to be rid of it. */
function souvenir(item, ctx) {
  const name = fmt.gameName(item.game);
  const others = item.achievementCount - 1;
  const reason = [item.primaryAchievementName, others > 0 ? `${fmt.number(others)} more` : null].filter(Boolean).join(" and ");
  const about = [
    item.visibility === "PRIVATE" ? "Only you see it" : null,
    fmt.day(item.capturedAt),
    fmt.bytes(item.sizeBytes),
    item.likes ? fmt.plural(item.likes, "like") : null,
  ];

  return shot({
    src: item.url,
    href: item.url,
    title: name,
    sub: twoLines(h("span", { title: reason || null, text: reason || "Taken for an achievement" }), about.filter(Boolean).join(", ")),
    action: iconButton("trash-2", `Delete the souvenir for ${name}`, {
      small: true,
      danger: true,
      onclick: async (event) => {
        const control = event.currentTarget;
        const sure = await confirm({
          title: "Delete this souvenir?",
          body: `The screenshot for ${name} is removed from this server and disappears from your profile. This can’t be undone.`,
          confirmLabel: "Delete",
          danger: true,
        });
        if (!sure) return;
        const { ok } = await act(control, () => api.del(`/portal/api/souvenirs/${encodeURIComponent(item.id)}`), {
          done: ({ freedBytes }) => `Deleted, ${fmt.bytes(freedBytes)} freed`,
        });
        if (ok) ctx.refresh();
      },
    }),
  });
}

function customImage(item) {
  return shot({
    src: item.url,
    href: item.url,
    title: fmt.gameName(item.game),
    sub: fmt.imageKind(item.kind),
  });
}

function achievementsTable() {
  const table = createTable({
    label: "Achievements",
    /* A launcher that sends no store ID leaves the game unknown. */
    key: (row) => row.remoteGameId,
    empty: () => empty("Nothing synced yet", "Achievements sync while you play."),
    columns: [
      { key: "game", label: "Game", min: 200, tight: 140, render: (row) => gameCell(row.game, { link: false, sub: "", unknown: true }) },
      {
        key: "unlocked",
        label: "Unlocked",
        width: 96,
        render: (row) => twoLines(`${fmt.number(row.unlocked)} of ${fmt.number(row.total)}`, fold("synced", ago(row.updatedAt))),
      },
      {
        key: "progress",
        label: "",
        title: "Progress",
        width: 196,
        drop: 2,
        render: (row) => {
          const share = row.total ? row.unlocked / row.total : 0;
          return meter(share, { label: `${fmt.percent(share)} unlocked` });
        },
      },
      { key: "synced", label: "Synced", width: 136, drop: 1, render: (row) => agoAndDay(row.updatedAt) },
    ],
  });
  const more = moreButton(() => {
    all = true;
    show();
  });
  let all = false;
  let rows = [];

  const show = () => {
    const shown = all ? rows : rows.slice(0, ACHIEVEMENTS);
    table.update({ rows: shown });
    more.update(rows.length > shown.length, `Show all ${fmt.plural(rows.length, "game")}`);
  };

  return {
    node: h("div", {}, table.node, more.node),
    update(next) {
      rows = next;
      show();
    },
  };
}

/** `whom`: "From" for what came in, "With" for what went out. */
function sharesTable(label, whom, nothing) {
  return createTable({
    label,
    empty: () => h("p", { class: "hint", text: nothing }),
    columns: [
      {
        key: "game",
        label: "Game",
        min: 180,
        render: (row) => {
          const about = [`${whom} ${row.otherName ?? "another player"}`, row.label].filter(Boolean).join(", ");
          return gameCell(row.game, { link: false, sub: h("span", { title: about, text: about }) });
        },
      },
      { key: "size", label: "Size", num: true, width: 96, render: (row) => twoLines(fmt.bytes(row.sizeBytes), ago(row.createdAt)) },
    ],
  });
}

function sourcesTable() {
  return createTable({
    label: "Download sources",
    key: (row) => row.url,
    empty: () => h("p", { class: "hint", text: "Sources you add in the launcher show up here." }),
    columns: [
      {
        key: "name",
        label: "Source",
        min: 180,
        render: (row) =>
          row.name
            ? twoLines(row.name, h("span", { class: "mono", text: row.url }), { title: row.url })
            : h("span", { class: "mono cut", style: { display: "block" }, title: row.url, text: row.url }),
      },
      { key: "added", label: "Added", num: true, width: 104, render: (row) => h("span", { class: "small dim" }, ago(row.createdAt)) },
    ],
  });
}
