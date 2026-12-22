/**
 * What is on disk, and whether it still matches the database.
 *
 * Every other screen trusts the database. This one compares: sizes per kind of
 * file each time it opens, and file by file when a scan is asked for.
 */

import { h, fill, icon } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api } from "/assets/shared/js/api.js";
import { act, ago, button, confirm, facts, iconButton, meter, more, notice, section, toast, trouble, twoLines } from "/assets/shared/js/components/ui.js";
import { createTable, fold } from "/assets/shared/js/components/table.js";

const PER_PAGE = 25;

// ------------------------------------------------------------------ the scan

const KEPT = "hydra.scan";

/* A scan of a big library takes minutes, so it belongs to the page and not to
   the screen: it carries on when the screen is left, and its result is still
   there after coming back or loading the page again. */
const scan = { report: readKept(), startedAt: 0, error: null, changed: null, turn: 0 };

function readKept() {
  try {
    return JSON.parse(sessionStorage.getItem(KEPT));
  } catch {
    return null;
  }
}

function keep(report) {
  scan.report = report;
  try {
    sessionStorage.setItem(KEPT, JSON.stringify(report));
  } catch {
    /* Too many findings to store: they last until the page is closed. */
    sessionStorage.removeItem(KEPT);
  }
}

/** After a restore: what was found, or is being looked for, is about a
 *  database that is no longer there. */
export function forgetScan() {
  scan.turn += 1;
  scan.report = null;
  scan.error = null;
  scan.startedAt = 0;
  sessionStorage.removeItem(KEPT);
  scan.changed?.();
}

async function runScan() {
  if (scan.startedAt) return;
  const mine = scan.turn;
  scan.startedAt = Date.now();
  scan.error = null;
  scan.changed?.();

  try {
    const { checkedAt, missing, orphans } = await api.get("/admin/api/storage/integrity");
    const names = missing.length || orphans.length ? await userNames() : new Map();
    const owned = (entry) => {
      const id = ownerOf(entry);
      return { ...entry, owner: id ? { id, displayName: names.get(id) } : null };
    };
    if (mine !== scan.turn) return;
    keep({ checkedAt, missing: missing.map(owned), unused: orphans.map(owned) });
  } catch (error) {
    if (mine !== scan.turn) return;
    if (error.status !== 401) scan.error = error.message;
  }
  scan.startedAt = 0;
  scan.changed?.();
}

/** Whose file it is. Not every finding names its user, but most paths do. */
function ownerOf({ key, detail }) {
  return detail?.userId ?? /^(?:cloud-saves|images\/[^/]+)\/([^/]+)\//.exec(key)?.[1];
}

/** Names say more than ids, but a scan is worth showing without them. */
async function userNames() {
  try {
    const { rows } = await api.get("/admin/api/users", { perPage: 200 });
    return new Map(rows.map((user) => [user.id, fmt.userName(user)]));
  } catch {
    return new Map();
  }
}

const sum = (rows, read) => rows.reduce((total, row) => total + (read(row) || 0), 0);

// ---------------------------------------------------------------- the screen

export default {
  title: "Storage",

  create(ctx) {
    const onDisk = h("b");
    const files = h("span");
    const database = h("span");
    const areas = areasTable();
    const place = h("div");

    const panel = scanPanel();
    const missing = missingSection(ctx);
    const unused = unusedSection(ctx, (keys, skipped) => {
      const { report } = scan;
      const left = new Set(skipped);
      const gone = new Set(keys.filter((key) => !left.has(key)));
      keep({
        ...report,
        unused: report.unused.filter(({ key }) => !gone.has(key)).map((entry) => (left.has(entry.key) ? { ...entry, leftAlone: true } : entry)),
      });
      draw();
      /* The button that was pressed went with the last of the files. */
      const focused = document.activeElement;
      if (focused === document.body || focused?.closest("[hidden]")) panel.focus({ preventScroll: true });
      ctx.refresh();
    });

    let stored = 0;
    const draw = () => {
      panel.update(stored);
      missing.update(scan.report, ctx.query.missing);
      unused.update(scan.report, ctx.query.unused);
    };
    scan.changed = draw;
    const ticking = setInterval(panel.tick, 1000);
    ctx.onLeave(() => {
      clearInterval(ticking);
      if (scan.changed === draw) scan.changed = null;
    });

    /* In one column the scan comes right after the sizes, and what it found
       right after the scan. */
    const at = (order, node) => {
      node.style.order = order;
      return node;
    };

    return {
      node: h(
        "div",
        { class: "cols merge" },
        h(
          "div",
          { class: "stack" },
          at(0, h("section", { "aria-label": "Files on disk" }, h("p", { class: "quota" }, onDisk, files, database), areas.node)),
          at(2, missing.node),
          at(3, unused.node),
        ),
        h("div", { class: "stack" }, at(1, panel.node), at(4, section({ title: "Where it is" }, place))),
      ),

      async load({ signal, changed }) {
        /* Turning a page of the results needs nothing from the server. */
        if (!changed()) return draw();

        const data = await api.get("/admin/api/storage", null, { signal });
        stored = sum(data.areas, (area) => area.files);

        onDisk.textContent = fmt.bytes(data.diskBytes);
        files.textContent = `in ${fmt.plural(stored, "file")}`;
        database.textContent = `plus a ${fmt.bytes(data.database.bytes)} database`;
        areas.update({ rows: data.areas.map((area) => ({ ...area, share: data.diskBytes ? area.bytes / data.diskBytes : 0 })) });
        fill(
          place,
          facts([
            ["Files", h("span", { class: "mono", text: data.root })],
            [
              "Database",
              data.database.files.map((file) =>
                h("div", { class: "row" }, h("span", { class: "mono cut", title: file.name, text: file.name }), h("span", { class: "push nowrap", text: fmt.bytes(file.bytes) })),
              ),
            ],
          ]),
        );
        draw();
      },
    };
  },
};

// -------------------------------------------------------------- sizes by kind

function areasTable() {
  return createTable({
    label: "Files on disk by kind",
    key: (row) => row.key,
    columns: [
      { key: "area", label: "Kind", min: 128, tight: 132, render: (row) => twoLines(h("b", { text: row.label }), h("span", { class: "mono", text: row.path })) },
      { key: "share", label: "Share", width: 164, drop: 2, render: (row) => meter(row.share, { label: `${fmt.percent(row.share, 1)} of everything on disk` }) },
      { key: "disk", label: "On disk", num: true, width: 106, tight: 96, render: (row) => twoLines(fmt.bytes(row.bytes), fmt.plural(row.files, "file")) },
      {
        key: "expected",
        label: "Database lists",
        num: true,
        width: 132,
        drop: 1,
        render: (row) =>
          row.tracked
            ? twoLines(fmt.bytes(row.expectedBytes), fmt.plural(row.expectedRows, "file"))
            : h("span", { class: "faint", title: "The database keeps no sizes for profile pictures. A scan checks them file by file.", text: "not recorded" }),
      },
      { key: "difference", label: "Difference", width: 116, tight: 92, render: difference },
    ],
  });
}

/** How far disk and database are apart, in colour once that is worth a scan. */
function difference(area) {
  if (!area.tracked) return null;
  const extra = area.bytes - area.expectedBytes;
  const fewer = area.expectedRows - area.files;
  if (!extra && !fewer) return h("span", { class: "faint", text: "None" });

  const text = extra ? `${fmt.bytes(Math.abs(extra))} ${extra > 0 ? "more" : "less"}` : `${fmt.plural(Math.abs(fewer), "file")} ${fewer > 0 ? "fewer" : "more"}`;
  /* A little more is normal: an upload landed a moment ago, or is still on its
     way. A file that is gone never is, however small. */
  const tolerance = Math.max(64 * 1024, area.expectedBytes * 0.01);
  if (Math.abs(extra) <= tolerance && fewer <= 0) return h("span", { class: "dim", title: "A small difference is normal while uploads arrive", text });
  return extra > 0 && fewer <= 0
    ? trouble(text, "warn", { title: "There is more on disk than the database lists. A scan finds the files nothing uses." })
    : trouble(text, "bad", { title: "Files the database lists are gone from disk. A scan finds which ones." });
}

// ----------------------------------------------------- running it, in the rail

function scanPanel() {
  const go = button("Run scan", { kind: "primary", onclick: runScan });
  const state = h("div", { class: "stack tight", role: "status" });
  /* Beside the button, so a scan moves nothing while it runs. */
  const checking = h("span");
  const elapsed = h("span");
  const progress = h("div", { class: "two small" }, checking, elapsed);

  const tick = () => {
    if (scan.startedAt) elapsed.textContent = `${fmt.duration((Date.now() - scan.startedAt) / 1000)} so far`;
  };

  return {
    node: h(
      "section",
      { class: "panel" },
      h("h2", { text: "Integrity scan" }),
      h(
        "div",
        { class: "stack tight" },
        h("p", {
          class: "small dim",
          text: "Finds files the database needs but are gone, and files nothing uses any more. It only looks, nothing is changed or deleted. Thousands of files can take minutes, and you can leave this screen meanwhile.",
        }),
        state,
        h("div", { class: "row", style: { gap: "12px" } }, go, progress),
      ),
    ),

    tick,
    focus: () => go.focus({ preventScroll: true }),

    update(count) {
      const running = Boolean(scan.startedAt);
      go.querySelector(".label-text").textContent = running ? "Scanning…" : scan.report ? "Scan again" : "Run scan";
      if (running) go.setAttribute("aria-busy", "true");
      else go.removeAttribute("aria-busy");

      progress.hidden = !running;
      checking.textContent = `Checking ${fmt.plural(count, "file")}`;
      tick();

      state.hidden = !scan.report && !scan.error;
      fill(
        state,
        scan.error
          ? notice({
              tone: "bad",
              title: "The scan didn’t finish",
              detail: h("div", {}, h("div", { text: scan.error }), scan.report ? h("div", { text: "Below is the result of the scan before." }) : null),
            })
          : null,
        scan.report ? outcome(scan.report) : null,
      );
    },
  };
}

function outcome({ checkedAt, missing, unused }) {
  const gone = trouble(fmt.plural(missing.length, "file"), "bad");
  /* Keeps the line as tall as the others. */
  gone.style.verticalAlign = "top";
  return h(
    "div",
    { class: "stack tight" },
    missing.length || unused.length ? null : h("p", {}, h("b", { text: "Everything matches" }), h("br"), "Every record has its file, and every file has a record."),
    facts(
      [
        ["Missing", missing.length ? gone : "None"],
        ["Unused", unused.length ? `${fmt.plural(unused.length, "file")}, ${fmt.bytes(sum(unused, (entry) => entry.bytes))}` : "None"],
        ["Checked", ago(checkedAt)],
      ],
      { className: "spread" },
    ),
  );
}

// ------------------------------------------------------------ what it found

const KINDS = {
  cloudSaveBlob: "Cloud save file",
  unregisteredBlob: "Cloud save file, no record of it",
  backup: "Backup",
  emulationSave: "Emulation save",
  artwork: "Custom image",
  souvenir: "Souvenir",
  hdScreenshot: "HD screenshot",
  banner: "Profile banner",
  avatar: "Profile avatar",
};

const FOLDERS = [
  ["cloud-saves/", "Cloud save file"],
  ["artifacts/", "Backup"],
  ["emulation-saves/", "Emulation save"],
  ["images/artwork/", "Custom image"],
  ["images/souvenirs/", "Souvenir"],
  ["images/screenshots-hd/", "HD screenshot"],
  ["images/banners/", "Profile banner"],
  ["images/avatars/", "Profile avatar"],
];

const path = (row) => h("span", { class: "mono", text: row.key });

/** A missing file's owner always exists. That of an unused one may be the
 *  very user whose deletion left it behind. */
function owner({ owner: user, detail }) {
  if (!user) return h("span", { class: "faint", text: "Unknown" });
  const text = user.displayName ?? user.id;
  const className = `cut${user.displayName ? "" : " mono"}`;
  return user.displayName || detail
    ? h("a", { class: `${className} link`, style: { display: "block" }, href: `#${fmt.userPath(user)}`, title: text, text })
    : h("span", { class: `${className} faint`, style: { display: "block" }, title: text, text });
}

/** One page of a list that is already here. */
function pageOf(rows, wanted) {
  const pageCount = Math.max(1, Math.ceil(rows.length / PER_PAGE));
  const page = Math.min(pageCount, Math.max(1, Math.floor(Number(wanted)) || 1));
  return {
    rows: rows.slice((page - 1) * PER_PAGE, page * PER_PAGE),
    page: pageCount > 1 ? { page, perPage: PER_PAGE, total: rows.length, pageCount } : null,
  };
}

function missingSection(ctx) {
  const note = h("span");
  const table = createTable({
    label: "Missing files",
    /* Two saves can miss the same file. */
    key: (row) => [row.kind, row.key, row.detail.snapshotId].join(" "),
    onPage: (page) => ctx.setQuery({ missing: page > 1 ? page : null }),
    columns: [
      {
        key: "file",
        label: "File",
        min: 196,
        render: (row) =>
          twoLines([KINDS[row.kind] ?? fmt.label(row.kind), row.detail.bytes ? fold("size", `, ${fmt.bytes(row.detail.bytes)}`) : null], path(row), {
            title: row.key,
          }),
      },
      { key: "owner", label: "Owner", width: 152, render: owner },
      { key: "size", label: "Size", num: true, width: 96, drop: 1, render: (row) => (row.detail.bytes ? fmt.bytes(row.detail.bytes) : h("span", { class: "faint", text: "unknown" })) },
    ],
  });

  const node = section(
    {
      title: "Missing files",
      note,
      lead: "The database lists these, but they are gone from disk. Restoring a save that needs one comes back incomplete. Deleting that save is usually the honest fix: the launcher then uploads it again from the computer that still has the files.",
    },
    table.node,
  );

  return {
    node,
    update(report, page) {
      const rows = report?.missing ?? [];
      node.hidden = !rows.length;
      const bytes = sum(rows, (row) => row.detail.bytes);
      note.textContent = `${fmt.plural(rows.length, "file")}${bytes ? `, ${fmt.bytes(bytes)}` : ""}`;
      table.update(pageOf(rows, page));
    },
  };
}

/** `onDeleted` gets the paths that were sent, and those the server refused. */
function unusedSection(ctx, onDeleted) {
  const note = h("span");
  const schedule = more("Schedule", "/schedule");
  schedule.title = "Cleanups that run on their own";

  async function remove(rows, control) {
    const one = rows.length === 1;
    const size = fmt.bytes(sum(rows, (row) => row.bytes));
    const sure = await confirm({
      title: one ? "Delete this file?" : "Delete all unused files?",
      body: `${one ? `${rows[0].key}, ${size},` : `${fmt.plural(rows.length, "file")}, ${size} in total,`} will be removed from disk. This can’t be undone. ${
        one ? "It is" : "Each one is"
      } checked against the database again first, so a file that came into use since the scan is kept.`,
      confirmLabel: one ? "Delete file" : "Delete files",
      danger: true,
    });
    if (!sure) return;

    const keys = rows.map((row) => row.key);
    const { ok, value } = await act(control, () => api.post("/admin/api/maintenance/delete-orphan-files", { keys }), {
      busy: "Deleting…",
      done: ({ result }) => (result.deleted ? `Deleted ${fmt.plural(result.deleted, "file")}, ${fmt.bytes(result.freedBytes)} freed` : null),
    });
    if (!ok) return;
    const { skipped } = value.result;
    if (skipped.length) toast(`${fmt.plural(skipped.length, "file")} left alone`, "note");
    onDeleted(keys, skipped);
  }

  const table = createTable({
    label: "Unused files",
    key: (row) => row.key,
    onPage: (page) => ctx.setQuery({ unused: page > 1 ? page : null }),
    columns: [
      {
        key: "file",
        label: "File",
        min: 180,
        render: (row) => {
          const kind = FOLDERS.find(([folder]) => row.key.startsWith(folder))?.[1] ?? "Unknown file";
          return twoLines(
            row.leftAlone ? [`${kind}, `, h("span", { class: "warn", text: "left alone" })] : kind,
            path(row),
            { title: row.leftAlone ? `${row.key}\nThe server didn’t delete it: it is in use again, or not a kind of file it deletes` : row.key },
          );
        },
      },
      { key: "owner", label: "Owner", width: 152, drop: 1, render: owner },
      { key: "size", label: "Size", num: true, width: 96, render: (row) => fmt.bytes(row.bytes) },
      {
        key: "actions",
        label: "",
        className: "actions",
        width: 72,
        render: (row) => [
          row.key.startsWith("images/")
            ? h("a", { class: "icon-btn small", href: `/${row.key}`, target: "_blank", rel: "noreferrer", "aria-label": "Open the picture", title: "Open the picture" }, icon("external-link"))
            : null,
          iconButton("trash-2", "Delete", { small: true, danger: true, onclick: (event) => remove([row], event.currentTarget) }),
        ],
      },
    ],
  });

  const node = section(
    {
      title: "Unused files",
      note,
      lead: "No save, picture or profile in the database points at these, so they only take up space.",
      actions: [
        schedule,
        button("Delete all", { kind: "danger", small: true, onclick: (event) => remove(scan.report.unused, event.currentTarget) }),
      ],
    },
    table.node,
  );

  return {
    node,
    update(report, page) {
      const rows = report?.unused ?? [];
      node.hidden = !rows.length;
      note.textContent = `${fmt.plural(rows.length, "file")}, ${fmt.bytes(sum(rows, (row) => row.bytes))}`;
      table.update(pageOf(rows, page));
    },
  };
}
