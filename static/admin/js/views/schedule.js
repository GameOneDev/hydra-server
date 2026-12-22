/**
 * The housekeeping the server does on its own: what each task is for, when it
 * runs next and how its last run went.
 *
 * A task opens in a drawer. The address names it (`?task=<id>`), so an alert
 * can link straight to the task it is about.
 */

import { h, fill } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api } from "/assets/shared/js/api.js";
import {
  act,
  ago,
  button,
  confirm,
  detailPanel,
  empty,
  facts,
  iconButton,
  openDrawer,
  section,
  toast,
  toggle,
  trouble,
} from "/assets/shared/js/components/ui.js";
import { createTable, fold } from "/assets/shared/js/components/table.js";
import { describe, triggerEditor } from "/assets/admin/js/components/triggers.js";

/* The scheduler looks for due tasks every 30 seconds. */
const TICK = 30_000;
const POLL = 3000;
/* After a failed look: each one puts a message on screen. */
const RETRY = 30_000;

const STARTED_BY = {
  timer: "On a timer",
  schedule: "On a timer",
  startup: "The server started",
  after: "After another task",
  event: "After an event",
  condition: "A number crossed its line",
  manual: "By hand",
};

const pathOf = (id) => `/admin/api/schedule/${encodeURIComponent(id)}`;

/** What a run reports, as a line: no full stop, no dash joining two facts. */
function line(text) {
  const plain = (text ?? "").replaceAll(" — ", ", ").replace(/\.$/, "");
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}

const took = (ms) => (ms < 1000 ? `${fmt.number(ms)} ms` : fmt.duration(ms / 1000));

export default {
  title: "Schedule",

  create(ctx) {
    let data = null;
    let skew = 0;
    let drawer = null;
    let timer = null;
    let pulse = null;
    /* Tasks someone started from here, with the moment they did. */
    const started = new Map();

    const summary = h("div", { style: { marginBottom: "12px" } });
    const utc = h("span", {});
    const said = h("p", { class: "sr", role: "status" });
    const table = createTable({
      label: "Tasks",
      columns: columns({ open, run, power }),
      onRow: (task) => open(task.id),
      empty: () => empty("No tasks", "This server has nothing to run on its own."),
    });
    const node = h("div", {}, summary, table.node, said);

    const tell = setInterval(showClock, 10_000);
    ctx.onLeave(() => {
      clearTimeout(timer);
      clearInterval(tell);
    });

    function open(task) {
      ctx.setQuery({ task });
    }

    /** The tasks as the screen shows them, with what only this page knows. */
    function rows() {
      return data.tasks.map((task) => ({
        ...task,
        about: [task.brief, task.description],
        starts: task.triggers.map((trigger) => describe(trigger, data.vocabulary)),
        running: task.running || started.has(task.id),
        since: started.get(task.id) ?? null,
      }));
    }

    function draw() {
      const tasks = rows();
      drawSummary(tasks);
      table.update({ rows: tasks });
      if (drawer) drawer.show(tasks.find((task) => task.id === drawer.id), data.vocabulary);
    }

    let summarised = "";
    function drawSummary(tasks) {
      const on = tasks.filter((task) => task.enabled);
      const failed = tasks.filter((task) => task.lastStatus === "error");
      const next = on
        .filter((task) => task.nextRunAt)
        .reduce((first, task) => (!first || Date.parse(task.nextRunAt) < Date.parse(first.nextRunAt) ? task : first), null);
      showClock();

      const now = JSON.stringify([on.length, next, failed.map((task) => task.id)]);
      if (now === summarised) return;
      summarised = now;
      fill(
        summary,
        facts(
          [
            ["On", `${on.length} of ${fmt.plural(tasks.length, "task")}`],
            ["Next", next ? [taskLink(next, open), ", ", ago(next.nextRunAt)] : "Nothing on a timer"],
            failed.length
              ? [
                  "Failed",
                  trouble(
                    h(
                      "span",
                      { style: { whiteSpace: "normal" } },
                      failed.map((task, index) => [index ? ", " : null, taskLink(task, open)]),
                    ),
                    "bad",
                  ),
                ]
              : null,
            ["Server clock", utc],
          ],
          { inline: true },
        ),
      );
    }

    function showClock() {
      utc.textContent = `${new Date(Date.now() + skew).toISOString().slice(11, 16)} UTC`;
    }

    /** Puts one task's new state on screen before the list is read again. */
    function adopt(task) {
      data.tasks = data.tasks.map((old) => (old.id === task.id ? task : old));
      draw();
    }

    /* A task can start or finish without anyone touching this page. */
    function watch() {
      clearTimeout(timer);
      const due = data.tasks.filter((task) => task.enabled && task.nextRunAt).map((task) => Date.parse(task.nextRunAt));
      const busy = data.tasks.some((task) => task.running && !started.has(task.id));
      if (!busy && !due.length) return;
      again(busy ? POLL : Math.max(0, Math.min(...due) - Date.now() - skew) + TICK + POLL);
    }

    function again(wait) {
      clearTimeout(timer);
      /* Longer than setTimeout can count: nobody keeps a page open for that. */
      if (wait < 2 ** 31) timer = setTimeout(() => ctx.refresh(), wait);
    }

    async function run(task, control) {
      if (task.running) return;
      if (task.danger && !(await sureToRun(ctx, task, control))) return;

      const { ok, value } = await act(control, () => {
        started.set(task.id, Date.now());
        pulse ??= setInterval(showElapsed, 1000);
        draw();
        return api.post(`${pathOf(task.id)}/run`);
      });

      started.delete(task.id);
      if (!started.size) {
        clearInterval(pulse);
        pulse = null;
      }
      if (ok) {
        const result = `${task.title}: ${line(value.result.summary)}`;
        adopt(value.task);
        if (node.isConnected) said.textContent = result;
        else toast(result);
      } else {
        draw();
      }
      await ctx.refresh();
    }

    async function power(task, enabled, control) {
      if (enabled && task.danger && !(await sureToSwitchOn(ctx, task, control.node))) return;

      control.set(enabled);
      const { ok, value } = await act(control.node, () => api.put(pathOf(task.id), { enabled }), {
        done: `“${task.title}” is ${enabled ? "on" : "off"}`,
      });
      if (!ok) return control.set(!enabled);
      adopt(value.task);
      ctx.refresh();
    }

    /** Opens, closes or swaps the drawer until it shows what the address says. */
    async function follow() {
      const id = ctx.query.task ?? null;
      if (drawer?.id === id || (!drawer && !id)) return;

      if (drawer) {
        const kept = drawer;
        await kept.close();
        /* Unsaved edits, and a decision to stay with them. */
        if (drawer === kept) ctx.setQuery({ task: kept.id });
        return;
      }

      const task = rows().find((candidate) => candidate.id === id);
      if (!task) {
        toast(`There is no task called ${id}`, "bad");
        ctx.setQuery({ task: null });
        return;
      }
      drawer = taskDrawer(task, data.vocabulary, {
        run,
        power,
        onSaved: (saved) => {
          adopt(saved);
          ctx.refresh();
        },
        onClose: () => {
          drawer = null;
          /* The row may have been redrawn since, taking with it the link the
             browser would give the focus back to. */
          if (document.activeElement === document.body) {
            node.querySelector(`tr[data-key="${CSS.escape(id)}"] a`)?.focus({ preventScroll: true });
          }
          if (ctx.query.task === id) ctx.setQuery({ task: null });
          else follow();
        },
      });
    }

    return {
      node,

      async load({ reason, signal }) {
        if (reason !== "query") {
          try {
            data = await api.get("/admin/api/schedule", null, { signal });
          } catch (error) {
            /* One failed look must not be the last. */
            if (data && error.name !== "AbortError" && error.status !== 401) again(RETRY);
            throw error;
          }
          skew = Date.parse(data.now) - Date.now();
          draw();
          watch();
        }
        /* Opening a screen closes what is on top of the page, so the drawer has
           to wait until the screen is there. */
        if (reason === "open") setTimeout(() => node.isConnected && follow());
        else follow();
      },
    };
  },
};

function showElapsed() {
  for (const node of document.querySelectorAll("[data-since]")) {
    node.textContent = `, ${fmt.duration((Date.now() - node.dataset.since) / 1000)}`;
  }
}

// ------------------------------------------------------------------------ list

function taskLink(task, open) {
  return h("a", {
    class: "link",
    href: `#/schedule?task=${encodeURIComponent(task.id)}`,
    text: task.title,
    onclick: (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      open(task.id);
    },
  });
}

function columns({ open, run, power }) {
  return [
    {
      key: "enabled",
      label: "On",
      width: 60,
      render: (task) => {
        const control = toggle({
          label: `Run “${task.title}” on its own`,
          checked: task.enabled,
          onChange: (value) => power(task, value, control),
        });
        return h("div", { class: "row" }, control.node);
      },
    },
    {
      key: "task",
      label: "Task",
      min: 152,
      render: (task) =>
        h("div", { class: "two" }, h("b", {}, taskLink(task, open)), h("span", { text: task.about[0] }), fold("last", lastRunBriefly(task))),
    },
    { key: "next", label: "Next run", width: 232, drop: 3, render: nextRun },
    { key: "last", label: "Last run", min: 168, drop: 1, render: (task) => lastRun(task) },
    {
      key: "actions",
      label: "",
      className: "actions",
      width: 40,
      render: (task) => {
        const control = iconButton("play", task.running ? "Running" : "Run now", {
          small: true,
          act: "run",
          onclick: () => run(task, control),
        });
        control.setAttribute("aria-busy", String(task.running));
        return control;
      },
    },
  ];
}

function nextRun(task) {
  if (!task.enabled) return h("span", { class: "faint", text: "Off" });
  const starts = task.starts.slice(0, 2);
  if (task.starts.length > 2) starts.push(`and ${fmt.plural(task.starts.length - 2, "more way", "more ways")}`);
  return h(
    "div",
    { class: "two", title: task.starts.join("\n") || null },
    nextTime(task) ?? h("span", { text: task.starts.length ? "No set time" : "When you run it" }),
    ...starts.map((text) => h("span", { class: "small faint cut", text })),
  );
}

/** The moment the timer fires, if there is one. */
function nextTime(task) {
  if (!task.enabled || !task.nextRunAt) return null;
  return Date.parse(task.nextRunAt) > Date.now() ? ago(task.nextRunAt) : h("span", { text: task.running ? "Now" : "Any moment now" });
}

/** The same in a few words, under the name when "Last run" has no room. */
function lastRunBriefly(task) {
  if (task.running) return "Running";
  if (!task.lastRunAt) return "Never ran";
  return task.lastStatus === "error"
    ? trouble(h("span", {}, "Failed ", ago(task.lastRunAt)), "bad")
    : h("span", {}, "Ran ", ago(task.lastRunAt));
}

/** How the last run went, and why if it failed. `full` adds how long it took. */
function lastRun(task, { full = false } = {}) {
  if (task.running) {
    return h(
      "span",
      { class: "row" },
      h("span", { class: "working", "aria-hidden": "true" }, ...Array.from({ length: 5 }, () => h("i"))),
      h("span", {}, "Running", task.since ? h("span", { dataset: { since: task.since } }) : null),
    );
  }
  if (!task.lastRunAt) return h("span", { class: "faint", text: "Never" });

  const failed = task.lastStatus === "error";
  const time = full && task.lastDurationMs !== null ? `, took ${took(task.lastDurationMs)}` : null;
  const result = line(task.lastSummary);
  return h(
    "div",
    { class: "two" },
    failed ? h("span", {}, trouble(h("span", {}, "Failed ", ago(task.lastRunAt), time), "bad")) : h("span", {}, ago(task.lastRunAt), time),
    failed || full
      ? h("span", { class: "wrap-any" }, h("span", { class: "dim", text: result }))
      : h("span", { class: "cut", title: result, text: result }),
  );
}

// --------------------------------------------------------------- confirmations

async function sureToRun(ctx, task, control) {
  const { ok, value } = await act(control, () => loss(task));
  return ok && ctx.here && confirm({ title: `Run “${task.title}” now?`, body: value, confirmLabel: "Run now", danger: true });
}

async function sureToSwitchOn(ctx, task, control) {
  const { ok, value } = await act(control, () => loss(task));
  const when = task.starts.length
    ? `Once it is on, it runs without asking: ${task.starts.map((text) => text.charAt(0).toLowerCase() + text.slice(1)).join(", or ")}.`
    : "Nothing starts it yet. Once it has a trigger, it runs without asking.";
  return ok && ctx.here && confirm({ title: `Let “${task.title}” run on its own?`, body: `${when} ${value}`, confirmLabel: "Turn on", danger: true });
}

/** What a task that deletes for good would delete now. */
async function loss(task) {
  if (task.id !== "delete-retained-versions") return `${task.about[1]} This can’t be undone.`;
  const { total, matchedBytes } = await api.get("/admin/api/saves", { state: "superseded", perPage: 1 });
  if (!total) return "It deletes the older versions of every save, for all users. There are none right now.";
  return `It deletes the older versions of every save, for all users: ${fmt.number(total)} right now, ${fmt.bytes(matchedBytes)} in total. The save in use for each game stays, but nobody can go back to an older one. This can’t be undone.`;
}

// ---------------------------------------------------------------------- drawer

/**
 * One task: its switch, its last run, what starts it, and its log.
 *
 * `show(task, vocabulary)` puts a new state in without touching unsaved edits
 * or open runs. `close()` asks first if there are any edits.
 */
function taskDrawer(task, vocabulary, { run, power, onSaved, onClose }) {
  let now = task;

  // ---- state

  const next = h("p", {});
  const last = h("div", { class: "small", role: "status" });
  const control = toggle({ label: "Run on its own", checked: task.enabled, onChange: (value) => power(now, value, control) });
  const start = button("Run now", { icon: "play", small: true, onclick: () => run(now, start) });

  const drawState = () => {
    control.set(now.enabled);
    start.setAttribute("aria-busy", String(now.running));
    start.querySelector(".label-text").textContent = now.running ? "Running" : "Run now";
    fill(last, lastRun(now, { full: true }));
    fill(next, ...whenNext(now));
    lead.textContent = now.enabled
      ? "Any one of these starts it. Changes apply once you save them."
      : "The task is off, so none of these start it now. Changes apply once you save them.";
  };

  // ---- triggers

  const lead = h("p", { class: "lead" });
  const unsaved = h("span", { class: "small dim", text: "Unsaved changes" });
  const save = button("Save changes", { kind: "primary" });
  save.type = "submit";
  const discard = button("Discard", { onclick: () => editor.dirty && editor.replace(now.triggers) });
  const editor = triggerEditor({
    vocabulary,
    owner: task.id,
    onChange: () => {
      const { dirty } = editor;
      unsaved.hidden = !dirty;
      for (const each of [save, discard]) each.setAttribute("aria-disabled", String(!dirty));
    },
  });
  const form = h(
    "form",
    {
      class: "panel",
      novalidate: true,
      onsubmit: async (event) => {
        event.preventDefault();
        if (!editor.dirty || !editor.check()) return;
        const triggers = editor.value;
        const { ok, value } = await act(save, () => api.put(pathOf(task.id), { triggers }), {
          busy: "Saving",
          done: now.enabled ? "Saved" : "Saved, but the task is still off",
        });
        if (!ok) return;
        editor.saved(triggers, value.task.triggers);
        onSaved(value.task);
      },
    },
    editor.node,
    h("div", { class: "form-actions" }, save, discard, unsaved),
  );

  // ---- log

  const log = runLog(task.id);

  // ---- all of it

  const show = (state, words) => {
    const ran = state.lastRunAt !== now.lastRunAt;
    now = state;
    drawState();
    editor.adopt(now.triggers);
    editor.refresh(words);
    if (ran) log.read();
  };
  drawState();
  editor.adopt(task.triggers);
  log.read();

  const warnOnUnload = (event) => {
    if (editor.dirty) event.preventDefault();
  };
  addEventListener("beforeunload", warnOnUnload);

  const close = openDrawer({
    title: task.title,
    subtitle: task.about[1],
    body: h(
      "div",
      { class: "stack" },
      h(
        "ul",
        { class: "choices" },
        h("li", { style: { paddingTop: 0 } }, h("div", {}, h("b", { text: "Run on its own" }), next), control.node),
        h("li", {}, h("div", {}, h("b", { text: "Last run" }), last), start),
      ),
      section({ title: "What starts it" }, lead, form),
      log.node,
    ),
    beforeClose: (signal) =>
      !editor.dirty ||
      confirm({
        title: "Leave without saving?",
        body: `What starts “${task.title}” was changed but not saved. Closing this throws the changes away.`,
        confirmLabel: "Discard changes",
        danger: true,
        signal,
      }),
    onClose: () => {
      removeEventListener("beforeunload", warnOnUnload);
      onClose();
    },
  });

  return { id: task.id, show, close };
}

function whenNext(task) {
  if (!task.enabled) return ["Off. It runs only when you press Run now."];
  const time = nextTime(task);
  if (time) return ["Next run ", time, `, ${fmt.dateTime(task.nextRunAt)}`];
  return [task.starts.length ? "No set time. It waits for one of its triggers." : "Nothing starts it yet. Add a trigger below."];
}

/** The latest runs, each with what it kept. Returns `{ node, read }`. */
function runLog(id) {
  const table = createTable({
    label: "Runs",
    expand: { load: runDetail },
    empty: () => empty("No runs in the log", "Every run is listed here with its result."),
    columns: [
      {
        key: "at",
        label: "When",
        width: 128,
        render: (run) =>
          h("div", { class: "two" }, h("span", {}, ago(run.startedAt)), h("span", { text: `${fmt.day(run.startedAt)}, ${fmt.clock(run.startedAt)}` })),
      },
      {
        key: "result",
        label: "Result",
        min: 200,
        render: (run) =>
          h(
            "div",
            { class: "two" },
            run.status === "error" ? h("span", {}, trouble("Failed", "bad")) : null,
            h("span", { class: "wrap-any", text: line(run.summary) }),
            h("span", { text: `${startedBy(run)}, took ${took(run.durationMs)}` }),
          ),
      },
    ],
  });
  table.node.hidden = true;
  const problem = h("div", {}, h("p", { class: "small faint", text: "Loading…" }));

  let latest = null;
  const fetchRuns = async () => {
    const mine = (latest = {});
    const { runs } = await api.get(`${pathOf(id)}/runs`);
    if (mine !== latest) return;
    problem.replaceChildren();
    table.node.hidden = false;
    table.update({ rows: runs });
  };
  const read = async () => {
    try {
      await fetchRuns();
    } catch (error) {
      fill(problem, empty("The log didn’t load", error.message, button("Try again", { small: true, onclick: read })));
    }
  };

  const reload = iconButton("rotate-cw", "Reload the log", { small: true, onclick: () => act(reload, fetchRuns) });
  return { node: section({ title: "Run log", note: "latest first", actions: reload }, problem, table.node), read };
}

const startedBy = (run) => STARTED_BY[run.trigger] ?? run.trigger;

function runDetail(run) {
  /* What the row above already says, once more in the raw result. */
  const { summary, error, ...rest } = run.detail ?? {};
  return detailPanel(
    [
      ["Started", fmt.dateTime(run.startedAt)],
      ["Finished", fmt.dateTime(run.finishedAt)],
      ["Took", took(run.durationMs)],
      ["Outcome", run.status === "error" ? "Failed" : "Went through"],
      ["Started by", startedBy(run)],
      run.reason && run.trigger !== "manual" ? ["Because", line(run.reason)] : null,
      ["Result", line(run.summary)],
    ],
    Object.keys(rest).length ? rest : null,
  );
}
