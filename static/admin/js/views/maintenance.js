/** Copies of the database: taking one, keeping it, going back to it. */

import { h, fill } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api, download, upload } from "/assets/shared/js/api.js";
import {
  act,
  ago,
  agoAndDay,
  button,
  confirm,
  empty,
  facts,
  iconButton,
  meter,
  more,
  notice,
  section,
  toast,
  twoLines,
} from "/assets/shared/js/components/ui.js";
import { createTable, fold } from "/assets/shared/js/components/table.js";
import { FAMILIES } from "/assets/shared/js/components/events.js";
import { forgetScan } from "/assets/admin/js/views/storage.js";

/* What the server accepts, MAX_UPLOAD_BYTES in src/admin/backups.rs. It drops
   the connection past that, which would read as "can’t reach the server". */
const MAX_UPLOAD_BYTES = 2 * 1024 ** 3;

/* What the bar above the screen covers, in px. */
const TOP_BAR = 64;

export default {
  title: "Maintenance",

  create(ctx) {
    let data = null;

    const report = restoreReport({ onDismiss: () => backUp.focus({ preventScroll: true }) });
    const note = h("span");
    const hint = h("p", { class: "hint", style: { marginTop: "16px" } });
    const automatic = h("div");
    const place = h("div");

    const table = createTable({
      label: "Database backups",
      key: (row) => row.name,
      columns: columns(ctx, report),
      empty: () =>
        empty("No backups yet", `Take one now or upload one.${data.schedule.enabled ? " The schedule adds its own." : ""}`),
    });

    const backUp = button("Back up now", {
      kind: "primary",
      onclick: async () => {
        const { ok } = await act(backUp, () => api.post("/admin/api/backups"), {
          busy: "Backing up…",
          done: ({ backup }) => `Backup written, ${fmt.bytes(backup.bytes)}`,
        });
        if (ok) ctx.refresh();
      },
    });

    const node = h(
      "div",
      { class: "cols" },
      h(
        "div",
        { class: "stack" },
        report.node,
        section(
          {
            title: "Database backups",
            note,
            actions: [...uploader(ctx, report), backUp],
            lead: "The database knows which save belongs to whom. The save files are not in these backups, so copy the storage folder as well.",
          },
          table.node,
        ),
        inventory(),
      ),
      h(
        "div",
        { class: "stack" },
        section({ title: "Automatic backups", actions: more("Schedule", "/schedule?task=backup") }, automatic, hint),
        section({ title: "Where they are kept" }, place),
      ),
    );

    return {
      node,

      async load({ signal }) {
        data = await api.get("/admin/api/backups", null, { signal });
        const { backups, schedule } = data;

        note.textContent = backups.length ? `${fmt.plural(backups.length, "file")}, ${fmt.bytes(backups.reduce((sum, row) => sum + row.bytes, 0))}` : "";
        table.update({ rows: backups });

        const keep = Math.max(1, schedule.keep);
        fill(
          automatic,
          facts([
            ["Runs", schedule.enabled ? sentence(schedule.label) : "Off"],
            schedule.enabled && schedule.nextRunAt ? ["Next", ago(schedule.nextRunAt)] : null,
            ["Last run", ago(schedule.lastRunAt)],
            ["Keeps", keep === 1 ? "Only the newest" : `The newest ${fmt.number(keep)}`],
          ]),
        );
        hint.textContent = `Each new backup, by hand or not, deletes ${keep === 1 ? "every older one" : `the oldest ones past ${fmt.number(keep)}`}. Uploaded files count too.`;
        fill(place, facts([["Folder", h("span", { class: "mono", text: data.directory })], freeSpace(data.disk)]));
      },
    };
  },
};

function columns(ctx, report) {
  return [
    {
      key: "name",
      label: "File",
      min: 168,
      render: (row) =>
        twoLines(
          h("span", { class: "mono", text: row.name }),
          [isUploaded(row) ? "Uploaded" : null, fold("created", [isUploaded(row) ? ", " : null, ago(row.createdAt)]), fold("size", `, ${fmt.bytes(row.bytes)}`)],
          { title: row.name },
        ),
    },
    { key: "size", label: "Size", num: true, width: 112, drop: 1, render: (row) => fmt.bytes(row.bytes) },
    /* Goes before the size does: what they leave under the name counts on it. */
    { key: "created", label: "Created", width: 136, drop: 2, render: (row) => agoAndDay(row.createdAt) },
    {
      key: "actions",
      label: "",
      className: "actions",
      width: 144,
      render: (row) => [
        iconButton("download", "Download", { small: true, onclick: () => download(`${pathOf(row)}/download`) }),
        iconButton("trash-2", "Delete", { small: true, danger: true, onclick: (event) => remove(row, ctx, event.currentTarget) }),
        button("Restore", { small: true, act: "restore", onclick: (event) => restore(row, ctx, report, event.currentTarget) }),
      ],
    },
  ];
}

const pathOf = (row) => `/admin/api/backups/${encodeURIComponent(row.name)}`;

/* The file's date is when it arrived here, not when its data was current. */
const isUploaded = (row) => row.name.startsWith("hydra-uploaded-");

/** "every day at 03:00 UTC · when backup. happens", as the panel writes it. */
function sentence(label) {
  const text = Object.entries(FAMILIES).reduce(
    (words, [kind, [name]]) => words.replaceAll(`when ${kind} happens`, `when an event about ${fmt.inSentence(name)} is recorded`),
    label.replaceAll(" · ", ", "),
  );
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function freeSpace({ freeBytes, totalBytes }) {
  if (!totalBytes) return null;
  const used = 1 - freeBytes / totalBytes;
  return [
    "Disk",
    h(
      "div",
      { class: "row", style: { flexWrap: "wrap", gap: "4px 12px" } },
      h("span", { class: "nowrap", text: `${fmt.bytes(freeBytes)} free of ${fmt.bytes(totalBytes)}` }),
      meter(used, { limit: true, label: `${fmt.percent(used)} of the disk is in use` }),
    ),
  ];
}

/** The button, and the file input it stands in for: a bare one can't be
 *  styled to sit with the other actions. */
function uploader(ctx, report) {
  const picker = h("input", {
    type: "file",
    accept: ".db,.sqlite,.sqlite3,application/octet-stream",
    hidden: true,
    onchange: async () => {
      const [file] = picker.files;
      if (!file) return;

      const { ok, value } = await act(
        control,
        async () => {
          if (file.size > MAX_UPLOAD_BYTES) throw new Error(`${file.name} is ${fmt.bytes(file.size)}. The limit is ${fmt.bytes(MAX_UPLOAD_BYTES)}`);
          return refusal(() => upload("/admin/api/backups/upload", file));
        },
        { busy: "Uploading…", done: (result) => (result.refused ? null : `Stored as ${result.backup.name}`) },
      );
      /* The same file can be chosen again after a failure. */
      picker.value = "";
      if (!ok) return;
      if (value.refused) return report.show({ failed: `${file.name} wasn’t kept`, message: value.refused });
      ctx.refresh();
    },
  });
  const control = button("Upload backup", {
    icon: "upload",
    title: "Add a backup of this server that was kept somewhere else",
    onclick: () => picker.click(),
  });
  return [picker, control];
}

/**
 * A file the server can't use comes back with what to do instead, which takes
 * longer to read than a toast stays. That answer becomes a value; everything
 * else is still an error.
 */
async function refusal(action) {
  try {
    return await action();
  } catch (error) {
    if (error.status !== 400) throw error;
    return { refused: `${error.message.replaceAll(" — ", ", ").replaceAll("'", "’").replace(/\.$/, "")}.` };
  }
}

async function remove(row, ctx, control) {
  const sure = await confirm({
    title: "Delete this backup?",
    body: `${row.name}, ${fmt.bytes(row.bytes)}, is removed from the disk. This can’t be undone.`,
    confirmLabel: "Delete",
    danger: true,
  });
  if (!sure) return;

  const { ok } = await act(control, () => api.del(pathOf(row)), { done: `Backup deleted, ${fmt.bytes(row.bytes)} freed` });
  if (ok) ctx.refresh();
}

/**
 * Swaps the live database for a backup's contents.
 *
 * The word has to be typed: this replaces every row on the server, and unlike
 * the other destructive tools there is no partial version of it to preview.
 */
async function restore(row, ctx, report, control) {
  /* One at a time. */
  if (control.getAttribute("aria-busy") === "true") return;

  const source = isUploaded(row) ? "in this uploaded backup" : `in this backup, taken ${fmt.relative(row.createdAt)}`;
  const sure = await confirm({
    title: `Restore from ${row.name}?`,
    body: [
      h("p", { text: `Every user, save, older version and setting is replaced with what is ${source}. Anything recorded since it was taken is gone.` }),
      h("p", {
        class: "hint",
        text: "A backup of the current database is taken first, so you can undo this by restoring that one. Save files on the disk are not touched. Run the integrity scan on the Storage screen afterwards to see where the two disagree.",
      }),
    ],
    confirmLabel: "Restore",
    danger: true,
    requireText: "restore",
  });
  if (!sure) return;

  const { ok, value } = await act(control, () => refusal(() => api.post(`${pathOf(row)}/restore`)), {
    busy: "Restoring…",
    done: (result) => (result.refused ? null : "Database restored"),
  });
  if (!ok) return;

  if (!value.refused) forgetScan();
  report.show(
    value.refused
      ? { failed: `Nothing was restored from ${row.name}`, message: value.refused }
      : { name: row.name, at: new Date().toISOString(), rows: value.rows, tables: value.tables, safety: value.safetyBackup },
  );
  /* A new row even after a refusal: the safety backup may be there already. */
  ctx.refresh();
}

const REPORT_STORE = "hydra.restore-report";

/**
 * What the last restore did. It is the only record of which file undoes it, so
 * it stays until it is dismissed: through a reload, and through the visit to
 * the Storage screen it asks for.
 */
function restoreReport({ onDismiss }) {
  const node = h("div", { hidden: true });
  let kept = null;
  try {
    kept = JSON.parse(sessionStorage.getItem(REPORT_STORE));
  } catch {
    /* nothing was stored */
  }

  const keep = (report) => {
    kept = report;
    try {
      if (report) sessionStorage.setItem(REPORT_STORE, JSON.stringify(report));
      else sessionStorage.removeItem(REPORT_STORE);
    } catch {
      /* private mode: it lasts until the screen is left */
    }
  };

  const draw = (report) => {
    node.hidden = !report;
    if (!report) return node.replaceChildren();
    const dismiss = iconButton("x", "Dismiss", {
      small: true,
      onclick: () => {
        /* A failure only covered the report of the restore before it. */
        if (!report.failed) keep(null);
        draw(kept);
        onDismiss();
      },
    });
    dismiss.style.margin = "-7px -8px -7px 0";
    fill(
      node,
      report.failed
        ? notice({ title: report.failed, detail: report.message, tone: "bad", action: dismiss })
        : notice({ title: `Restored from ${report.name}`, detail: describe(report), icon: "circle-check", action: dismiss }),
    );
  };
  draw(kept);

  return {
    node,
    show(report) {
      if (!report.failed) keep(report);
      draw(report);
      /* It is at the top of the screen, and the backup may be far down the
         list, or the screen left by now. */
      if (node.isConnected && node.getBoundingClientRect().bottom > TOP_BAR) return;
      if (report.failed) toast(`${report.failed}. ${report.message}`, "bad");
      else toast(`The database from before is saved as ${report.safety}`, "note");
    },
  };
}

function describe({ at, rows, tables, safety }) {
  return h(
    "div",
    { class: "stack", style: { gap: "8px", maxWidth: "80ch" } },
    h("p", {}, `${fmt.plural(rows, "row")} in ${fmt.plural(tables, "table")} replaced what was there, `, ago(at), "."),
    h("p", {}, "The database from before is saved as ", h("span", { class: "mono wrap-any", text: safety }), ". Restore that one to undo this."),
    h("p", {
      text: "Save files on the disk stayed as they are, so the two can disagree now: a restored save may need a file that was deleted since, and files uploaded since belong to no save. The integrity scan on the Storage screen finds both.",
    }),
    h("div", { style: { marginTop: "4px" } }, h("a", { class: "btn small", href: "#/storage", text: "Check storage" })),
  );
}

function inventory() {
  const control = button("Download JSON", {
    icon: "file-json",
    onclick: () =>
      act(
        control,
        async () => saveFile(`hydra-server-inventory-${new Date().toISOString().slice(0, 10)}.json`, await api.get("/admin/api/maintenance/export")),
        { busy: "Preparing…", done: "Inventory downloaded" },
      ),
  });
  return section({
    title: "Inventory",
    actions: control,
    lead: "One file that lists every user, cloud save, backup and emulation save this server believes it holds. Use it to compare two points in time, or to look something up without the server. It has no save data in it, so it is not a backup.",
  });
}

function saveFile(name, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  h("a", { href: url, download: name }).click();
  URL.revokeObjectURL(url);
}
