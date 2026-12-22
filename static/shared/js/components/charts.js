/**
 * Charts, drawn by hand.
 *
 * What holds across all of them:
 *
 * - Marks are blocks, in neutral steps of the ramp. The accent marks "now".
 *   The only other colour comes from the games' own art, in the treemap.
 * - Every value is also written down, or one hover away.
 * - They are laid out for the width they have and again when it changes, so
 *   text and strokes keep their size.
 */

import { h, s, whenPlaced } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { quotaTone } from "/assets/shared/js/components/ui.js";

// ---------------------------------------------------------------- tooltip

let tip = null;

function showTip(event, title, rows) {
  hideTip();
  tip = h(
    "div",
    { class: "tip" },
    h("b", { text: title }),
    ...rows.map(([label, value]) => h("div", {}, h("span", { text: label }), h("span", { text: value }))),
  );
  /* A dialog covers the page, tooltips included, unless they are inside it. */
  (event.target.closest("dialog") ?? document.body).append(tip);

  const box = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(event.clientX + 14, innerWidth - box.width - 8))}px`;
  tip.style.top = `${event.clientY - box.height - 12 < 8 ? event.clientY + 20 : event.clientY - box.height - 12}px`;
}

export function hideTip() {
  tip?.remove();
  tip = null;
}

/** Shows a tooltip for a mark. `describe` returns `[title, rows]`. */
function explain(node, describe) {
  const show = (event) => showTip(event, ...describe());
  node.addEventListener("pointermove", show);
  node.addEventListener("pointerleave", hideTip);
  /* A finger doesn't hover: a tap shows it, until the next one or a scroll. */
  node.addEventListener("click", show);
  return node;
}
addEventListener("pointerdown", hideTip, true);
addEventListener("scroll", hideTip, { capture: true, passive: true });

/** Calls `draw(width)` with the container's real width, now and on resize. */
function responsive(host, draw) {
  let last = 0;
  const paint = (force) => {
    const width = Math.floor(host.clientWidth);
    if (!width || (width === last && !force)) return;
    last = width;
    draw(width);
  };
  whenPlaced(() => paint(false));
  new ResizeObserver(() => paint(false)).observe(host);
  return () => paint(true);
}

// -------------------------------------------------------------- bar chart

const CHART = { height: 252, base: 224, top: 16, left: 48 };

/** Three or four round gridlines that cover `max`. */
function ticks(max, unit = 1) {
  const rough = max / unit / 3;
  const power = 10 ** Math.floor(Math.log10(rough || 1));
  const step = Math.max(1 / unit, [1, 2, 2.5, 5, 10].find((factor) => factor * power >= rough) * power);
  const lines = [];
  for (let value = 0; value <= (max / unit) * 1.0001 || lines.length < 2; value += step) lines.push(value * unit);
  return lines;
}

/**
 * One bar a day. Returns `{ node, update(days, options) }`.
 *
 * Each day: `{ day, a, b, tip: [title, rows] }`. `a` stacks on `b`, which can
 * be left out. The last day is today and gets the accent; the tallest one has
 * its value written beside it.
 */
export function dayBars({ label }) {
  const node = h("div", { style: { minHeight: `${CHART.height}px` } });
  let days = [];
  let format = fmt.number;
  let unitFor = () => 1;
  let axis = fmt.compact;

  const draw = (width) => {
    if (!days.length) return node.replaceChildren();
    const { height, base, top, left } = CHART;
    const totals = days.map((day) => (day.a || 0) + (day.b || 0));
    const max = Math.max(1, ...totals);
    const lines = ticks(max, unitFor(max));
    /* The scale ends at the tallest bar, not at the next gridline: the peak
       is written beside its bar. */
    const y = (value) => Math.round(base - (value / Math.max(max, lines.at(-1))) * (base - top));
    const pitch = (width - left) / days.length;
    const bar = Math.max(2, Math.round(pitch * 0.65));
    const peak = totals.indexOf(Math.max(...totals));

    const svg = s("svg", {
      class: "chart",
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      "shape-rendering": "crispEdges",
      role: "img",
      "aria-label": `${label}. Highest: ${format(totals[peak])} on ${fmt.weekday(days[peak].day)}. Today: ${format(totals.at(-1))}.`,
    });

    for (const value of lines) {
      const at = y(value) + 0.5;
      svg.append(
        s("line", { class: "rule", x1: left, x2: width, y1: at, y2: at }),
        s("text", { x: 0, y: at + 4, text: axis(value) }),
      );
    }

    days.forEach((day, index) => {
      const slot = Math.round(left + index * pitch);
      const x = Math.round(left + index * pitch + (pitch - bar) / 2);
      const split = y(day.b || 0);
      const crest = y(totals[index]);
      const group = s(
        "g",
        { class: `day${index === days.length - 1 ? " now" : ""}` },
        s("rect", { class: "hit", x: slot, y: top, width: Math.ceil(pitch), height: base - top }),
        day.a ? s("rect", { class: "a", x, y: crest, width: bar, height: Math.max(1, split - crest - (day.b ? 1 : 0)) }) : null,
        day.b ? s("rect", { class: "b", x, y: split, width: bar, height: Math.max(1, base - split) }) : null,
      );
      svg.append(explain(group, () => day.tip));
    });

    const beside = left + peak * pitch;
    const leftward = beside > left + 90;
    svg.append(
      totals[peak]
        ? s("text", {
            class: "strong",
            x: Math.round(leftward ? beside - 4 + (pitch - bar) / 2 : beside + pitch + 4),
            y: y(max) + 9,
            "text-anchor": leftward ? "end" : "start",
            text: format(max),
          })
        : "",
    );

    /* A date about every 110px, then "Today" at the end. */
    const step = Math.max(1, Math.ceil(110 / pitch));
    for (let index = 0; index < days.length - step * 0.7; index += step) {
      svg.append(s("text", { x: Math.round(left + index * pitch + (pitch - bar) / 2), y: base + 20, text: fmt.day(days[index].day) }));
    }
    svg.append(s("text", { class: "strong", x: width - 2, y: base + 20, "text-anchor": "end", text: "Today" }));
    node.replaceChildren(svg);
  };

  const repaint = responsive(node, draw);
  return {
    node,
    update(next, options = {}) {
      days = next;
      format = options.format ?? fmt.number;
      axis = options.axis ?? fmt.compact;
      unitFor = options.unitFor ?? (() => 1);
      repaint();
    },
  };
}

/** The power of 1024 a byte axis should count in, so its lines are round. */
export function byteUnit(max) {
  return 1024 ** Math.max(0, Math.floor(Math.log2(Math.max(1, max)) / 10));
}

// ---------------------------------------------------------------- treemap

const GAP = 4;
const ART_RATIO = 2.14;

/* A remainder bigger than this share is a grey slab with nothing to say. It
   becomes a line of text under the pictures instead. */
const SLAB = 0.25;

/* The least a tile needs for a short name over a size. */
const LEAST = { w: 88, h: 52 };
const readable = (box) => box.w >= LEAST.w && box.h >= LEAST.h;

/**
 * What fills a disk, as the games themselves. Returns `{ node, update }`.
 *
 * `update(items, rest)`: items are `{ game, bytes }`, largest first; `rest` is
 * `{ bytes, names, count, label }` for everything not among them, `label`
 * being its name if "12 more games" isn't it. An item whose tile would be too
 * small to read joins the rest, so how many are shown depends on the width.
 */
export function treemap({ height, most = 20, link = true }) {
  const map = h("div", { class: "treemap" });
  const more = h("p", { class: "hint" });
  const node = h("div", {}, map, more);
  let items = [];
  let rest = null;

  /* The first `count` items as tiles, and the others as one, or as a line of
     text when that tile would be a slab or a speck. */
  const plan = (stored, count, width, tall) => {
    const folded = stored.slice(count);
    const other = {
      bytes: folded.reduce((sum, item) => sum + item.bytes, rest?.bytes ?? 0),
      names: [...folded.map((item) => fmt.gameName(item.game)), ...(rest?.names ?? [])],
      label: rest?.label ?? fmt.plural(folded.length + (rest?.count ?? 0), "more game"),
    };
    const boxes = stored.slice(0, count).map((item) => ({ value: item.bytes, item }));
    const all = boxes.reduce((sum, box) => sum + box.value, other.bytes);

    if (other.bytes > 0 && other.bytes <= all * SLAB) {
      const tiles = arrange([...boxes, { value: other.bytes, other }], width, tall);
      if (tiles.every(readable)) return { tiles };
    }
    return { tiles: arrange(boxes, width, tall), aside: other.bytes > 0 ? other : null };
  };

  const draw = (width) => {
    const stored = items.filter((item) => item.bytes > 0);
    const tall = width < 560 ? Math.min(height, 400) : height;
    /* About 17,000px² is what a picture and two lines of text look good in. */
    let count = Math.max(1, Math.min(most, stored.length, Math.floor((width * tall) / 17000)));
    let drawn = plan(stored, count, width, tall);
    while (count > 1 && !drawn.tiles.every(readable)) drawn = plan(stored, --count, width, tall);

    const { tiles, aside } = drawn;
    more.hidden = !aside || !tiles.length;
    more.textContent = aside ? leftOut(aside) : "";
    map.style.height = tiles.length ? `${tall}px` : "0";
    map.replaceChildren(...tiles.map((box) => tile(box, link)));
  };

  const repaint = responsive(map, draw);
  return {
    node,
    update(next, remainder = null) {
      const same = JSON.stringify([next, remainder]) === JSON.stringify([items, rest]);
      items = next;
      rest = remainder;
      /* Redrawing would blink every picture. */
      if (!same || !map.childElementCount) repaint();
    },
  };
}

/** "3 more games, 31 MB: Factorio, Hades and Celeste", as far as names help. */
function leftOut({ label, bytes, names }) {
  const size = `${label}, ${fmt.bytes(bytes)}`;
  return names.length && names.length <= 4 ? `${size}: ${fmt.list(names)}` : size;
}

function tile({ x, y, w, h: tall, item, other }, link) {
  const style = { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${tall}px` };

  if (other) {
    return h(
      "div",
      { style, title: `${other.label}, ${fmt.bytes(other.bytes)}` },
      tall > 96 && other.names.length ? h("p", { class: "rest", text: other.names.join(", ") }) : null,
      h("div", { class: "cap" }, h("b", { text: other.label }), h("span", { text: fmt.bytes(other.bytes) })),
    );
  }

  const name = fmt.gameName(item.game);
  const art = item.game?.coverUrl ? h("img", { alt: "", decoding: "async" }) : null;
  const box = h(
    link ? "a" : "div",
    {
      class: art ? "art" : null,
      style,
      href: link ? `#${fmt.gamePath(item.game)}` : null,
      title: `${name}, ${fmt.bytes(item.bytes)}`,
    },
    art,
    h("div", { class: "cap" }, h("b", { text: name }), h("span", { text: fmt.bytes(item.bytes) })),
  );
  if (art) backdrop(box, art, item.game.coverUrl);
  return box;
}

/**
 * Puts the game's art behind its name, without the logo: Steam has a "library
 * hero" for that. A few old games lack one, and other stores have nothing like
 * it. Their cover has the logo in it, so it is blurred to its colours.
 */
function backdrop(box, art, cover) {
  const soften = () => {
    box.classList.add("soft");
    art.onerror = () => {
      art.remove();
      box.classList.remove("art", "soft");
    };
    art.src = cover;
  };
  const hero = fmt.steamPicture(cover, "library_hero");
  if (!hero) return soften();
  art.onerror = soften;
  art.src = hero;
}

/**
 * A squarified treemap whose tiles suit wide pictures: it is laid out on a
 * canvas squeezed by a range of factors, and the arrangement whose tiles come
 * closest to the art's shape, without getting too small to label, wins.
 */
function arrange(items, width, height) {
  let best = [];
  let score = Infinity;
  for (let squeeze = 0.6; squeeze <= 3; squeeze += 0.05) {
    const boxes = layout(items, width, height, squeeze);
    const cost = boxes.reduce(
      (sum, box) =>
        sum +
        Math.abs(Math.log(box.w / box.h / ART_RATIO)) +
        Math.max(0, 64 - box.h) / 4 +
        Math.max(0, 112 - box.w) / 8,
      0,
    );
    if (cost < score) {
      score = cost;
      best = boxes;
    }
  }
  return best;
}

function layout(items, width, height, squeeze) {
  const total = items.reduce((sum, item) => sum + item.value, 0);
  const canvas = width / squeeze;
  const scale = (canvas * height) / total;
  const placed = [];
  let left = items.map((item) => ({ item, area: item.value * scale }));
  let [x, y, w, tall] = [0, 0, canvas, height];

  const worst = (row, side) => {
    const sum = row.reduce((area, entry) => area + entry.area, 0);
    return Math.max(...row.map(({ area }) => Math.max((side * side * area) / sum ** 2, sum ** 2 / (side * side * area))));
  };

  while (left.length) {
    const side = Math.min(w, tall);
    let count = 1;
    while (count < left.length && worst(left.slice(0, count + 1), side) <= worst(left.slice(0, count), side)) count += 1;
    const row = left.slice(0, count);
    const depth = row.reduce((sum, entry) => sum + entry.area, 0) / side;
    let along = 0;
    for (const { item, area } of row) {
      const length = area / depth;
      placed.push(
        w >= tall
          ? { item, x0: x, y0: y + along, x1: x + depth, y1: y + along + length }
          : { item, x0: x + along, y0: y, x1: x + along + length, y1: y + depth },
      );
      along += length;
    }
    if (w >= tall) {
      x += depth;
      w -= depth;
    } else {
      y += depth;
      tall -= depth;
    }
    left = left.slice(count);
  }

  /* Edges that nearly line up do line up. The sizes shift by a few pixels,
     which nobody can see; gutters that miss each other by three, everybody
     can. */
  const snapX = snapper(placed.flatMap((box) => [box.x0 * squeeze, box.x1 * squeeze]), width);
  const snapY = snapper(placed.flatMap((box) => [box.y0, box.y1]), height);
  return placed.map(({ item, x0, y0, x1, y1 }) => {
    const [l, r, t, b] = [snapX(x0 * squeeze), snapX(x1 * squeeze), snapY(y0), snapY(y1)];
    const inset = (edge, end) => (edge <= 0 || edge >= end ? 0 : GAP / 2);
    return {
      ...item,
      x: l + inset(l, width),
      y: t + inset(t, height),
      w: Math.max(1, r - l - inset(l, width) - inset(r, width)),
      h: Math.max(1, b - t - inset(t, height) - inset(b, height)),
    };
  });
}

/** Groups edges within 10px of each other and gives each group one line. */
function snapper(edges, end) {
  const lines = [];
  for (const edge of [...edges].sort((a, b) => a - b)) {
    const line = lines.at(-1);
    if (line && edge - line[0] <= 10) line.push(edge);
    else lines.push([edge]);
  }
  const at = lines.map((line) => {
    if (line[0] <= 1) return 0;
    if (line.at(-1) >= end - 1) return end;
    return Math.round(line.reduce((sum, edge) => sum + edge, 0) / line.length);
  });
  return (edge) => at[lines.findIndex((line) => edge >= line[0] - 0.01 && edge <= line.at(-1) + 0.01)];
}

/**
 * The band between a quota meter and the treemap under it: the filled blocks,
 * widening into the games that fill them. `update(share)` moves its corner and
 * gives it the meter's colour.
 */
export function zoomBand(label) {
  const shape = s("polygon", {});
  const art = s("svg", { viewBox: "0 0 100 32", preserveAspectRatio: "none", "aria-hidden": "true" }, shape);
  const node = h("div", {}, art, h("span", { text: label }));
  return {
    node,
    update(share) {
      node.className = `zoom ${quotaTone(share)}`.trim();
      const edge = Math.max(0, Math.min(1, share || 0)) * 100;
      shape.setAttribute("points", `0,0 ${edge},0 100,32 0,32`);
    },
  };
}

// ---------------------------------------------------------------- playtime

const LEVELS = 5;
const WEEKS = 53;

const dayKey = (at) =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

/**
 * A year of playtime, a block a day. Returns `{ node, update }`.
 *
 * `update({ seconds, days })`. `everyone` adds how many players a day had to
 * the tooltip; `caption` is the line under the total.
 */
export function playtime({ caption, everyone = false }) {
  const total = h("p", { class: "figure" });
  const months = h("div", { class: "heat-months", "aria-hidden": "true" });
  const grid = h("div", { class: "heat-grid", role: "img" });
  const heat = h("div", { class: "heat" }, months, grid);
  const node = h(
    "section",
    { class: "playtime" },
    h(
      "div",
      {},
      h("h2", { text: "Playtime" }),
      total,
      h("p", { class: "small faint", text: caption }),
      h(
        "div",
        { class: "heat-key", "aria-hidden": "true" },
        h("span", { text: "Less" }),
        ...Array.from({ length: LEVELS }, (_, level) => h("i", { class: `l${level}` })),
        h("span", { text: "More" }),
      ),
    ),
    heat,
  );

  let days = [];

  const draw = (width) => {
    /* Whole weeks only: as many as fit at a readable size, up to a year. */
    const weeks = Math.min(WEEKS, Math.floor((width + 3) / 14));
    const cell = Math.min(18, Math.floor((width + 3) / weeks) - 3);
    /* What whole pixels leave over goes between the weeks, so the last one
       ends where the page does. */
    const between = Math.min(6, (width - weeks * cell) / Math.max(1, weeks - 1));
    heat.style.setProperty("--cell", `${cell}px`);
    heat.style.setProperty("--between", `${between}px`);

    const byDay = new Map(days.map((entry) => [entry.day, entry]));
    const played = days.map((entry) => entry.totalSeconds).filter(Boolean).sort((a, b) => a - b);
    /* Levels by rank rather than by share of the longest day, or one marathon
       would turn the rest of the year the same shade of dark. */
    const rank = (share) => played[Math.floor(share * (played.length - 1))] ?? 0;
    const steps = [rank(0.35), rank(0.68), rank(0.92)];
    const level = (seconds) => (seconds ? 1 + steps.filter((step) => seconds > step).length : 0);

    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const cursor = new Date(today);
    cursor.setDate(today.getDate() - today.getDay() - (weeks - 1) * 7);

    const cells = [];
    const labels = [];
    let month = -1;
    let labelled = -9;
    for (let index = 0; cursor <= today; index += 1, cursor.setDate(cursor.getDate() + 1)) {
      const column = Math.floor(index / 7);
      if (cursor.getDay() === 0 && cursor.getMonth() !== month) {
        month = cursor.getMonth();
        /* The first month is usually a stub with no room for its name. */
        if (labels.length === 1 && column - labelled < 3) labels.pop();
        if (column - labelled >= 3 || !labels.length) {
          labels.push(h("span", { style: { left: `${column * (cell + between)}px` }, text: fmt.monthName(cursor) }));
          labelled = column;
        }
      }

      const key = dayKey(cursor);
      const entry = byDay.get(key);
      const seconds = entry?.totalSeconds ?? 0;
      const block = h("i", { class: `l${level(seconds)}${key === dayKey(today) ? " today" : ""}` });
      cells.push(
        explain(block, () => [
          fmt.weekday(key),
          seconds
            ? [
                ["Played", fmt.duration(seconds)],
                ...(everyone && entry.playerCount ? [["Players", fmt.number(entry.playerCount)]] : []),
                ...(entry.games ?? []).slice(0, 3).map((game) => [fmt.gameName(game), fmt.duration(game.seconds)]),
              ]
            : [["Nothing played", ""]],
        ]),
      );
    }
    months.replaceChildren(...labels);
    grid.replaceChildren(...cells);
    grid.setAttribute("aria-label", `Playtime by day. ${fmt.plural(played.length, "day")} with something played.`);
  };

  const repaint = responsive(heat, draw);
  return {
    node,
    update(data) {
      total.textContent = fmt.duration(data.seconds);
      days = data.days;
      repaint();
    },
  };
}
