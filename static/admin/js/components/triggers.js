/**
 * What starts a task: the words for a trigger, and the form that edits them.
 *
 * The form is made of rows that stay. A change updates its own row, so the
 * focus and what is typed in the others are never touched.
 */

import { h, fill } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { FAMILIES } from "/assets/shared/js/components/events.js";
import { button, field, iconButton } from "/assets/shared/js/components/ui.js";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const UNIT_MINUTES = { minute: 1, hour: 60, day: 1440, week: 10_080, month: 40_320 };
const LONGEST_MINUTES = 366 * 1440;
const WEEK_MINUTES = 7 * 1440;
const MB = 1024 ** 2;
const GB = 1024 ** 3;

const family = (kind) => FAMILIES[kind]?.[0] ?? kind;
const upper = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A saved trigger as a sentence. The server's own label is used where it reads
 * well; it names event families by their prefix and counts by their field.
 */
export function describe(trigger, vocabulary) {
  if (trigger.type === "startup" && trigger.delayMinutes) {
    return `${fmt.plural(trigger.delayMinutes, "minute")} after the server starts`;
  }
  if (trigger.type === "afterTask") {
    const title = vocabulary.tasks.find((task) => task.id === trigger.task)?.title ?? trigger.task;
    const wait = trigger.delayMinutes ? `${fmt.plural(trigger.delayMinutes, "minute")} after` : "After";
    return `${wait} “${title}”`;
  }
  if (trigger.type === "onEvent") {
    if (!trigger.kinds.length) return "When any event is recorded";
    return `When an event about ${fmt.list(trigger.kinds.map((kind) => fmt.inSentence(family(kind))), "disjunction")} is recorded`;
  }
  if (trigger.type === "condition") {
    const metric = vocabulary.metrics.find((entry) => entry.metric === trigger.metric);
    if (metric && !metric.bytes) {
      return `When there are ${trigger.comparison === "above" ? "more" : "fewer"} than ${fmt.number(trigger.value)} ${metric.label}`;
    }
  }
  return upper(trigger.label);
}

// -------------------------------------------------------------- the five kinds

/*
 * Each `build(trigger, context)` returns the row's content and `read`, which
 * gives the trigger as the controls have it now. `refresh` takes new readings
 * from the server. `blank` is what a trigger of the kind starts as.
 */
const KINDS = [
  {
    type: "every",
    label: "On a timer",
    blank: () => ({ type: "every", count: 1, unit: "day", atMinute: 180 }),
    build: everyFields,
  },
  {
    type: "startup",
    label: "When the server starts",
    blank: () => ({ type: "startup", delayMinutes: 5 }),
    build: startupFields,
  },
  {
    type: "afterTask",
    label: "After another task",
    blank: ({ others }) => ({ type: "afterTask", task: others[0].id, delayMinutes: 0 }),
    build: afterFields,
  },
  {
    type: "onEvent",
    label: "When something happens",
    blank: () => ({ type: "onEvent", kinds: [], minGapMinutes: 60 }),
    build: eventFields,
  },
  {
    type: "condition",
    label: "When a number crosses a line",
    blank: ({ vocabulary: { metrics } }) => ({
      type: "condition",
      metric: metrics[0].metric,
      comparison: metrics[0].comparison,
      value: threshold(metrics[0]),
      minGapMinutes: 60,
    }),
    build: conditionFields,
  },
];

const threshold = (metric) => (metric.bytes ? 5 * GB : 10);

function everyFields(trigger, { vocabulary }) {
  const timed = (name) => Boolean(vocabulary.units.find((entry) => entry.unit === name)?.timeOfDay);
  const count = numberInput("How many", trigger.count, 1, 999);
  const unit = select("Unit", vocabulary.units.map((entry) => [entry.unit, entry.unit]), trigger.unit);
  /* What the server assumes when a stored trigger leaves these out; a unit
     picked here starts from a quiet hour on Sunday instead. */
  const weekday = select("Day of the week", WEEKDAYS.map((name, index) => [index, name]), trigger.weekday ?? (trigger.unit === "week" ? 0 : 6));
  const day = numberInput("Day of the month", trigger.day ?? 1, 1, 31);
  const time = h("input", {
    class: "input",
    type: "time",
    required: true,
    "aria-label": "Time of day, UTC",
    value: clock(trigger.atMinute ?? (timed(trigger.unit) ? 0 : 180)),
  });
  const onWeekday = h("span", {}, "on", weekday);
  const onDay = h("span", {}, "on day", day);
  const at = h("span", {}, "at", time, "UTC");
  const note = h("p", { class: "hint" });

  const show = () => {
    const shortest = Math.ceil(vocabulary.limits.minGapMinutes / UNIT_MINUTES[unit.value]);
    count.min = shortest;
    count.max = Math.min(999, Math.floor(LONGEST_MINUTES / UNIT_MINUTES[unit.value]));
    for (const option of unit.options) option.text = count.value === "1" ? option.value : `${option.value}s`;
    onWeekday.hidden = unit.value !== "week";
    onDay.hidden = unit.value !== "month";
    at.hidden = !timed(unit.value);
    note.textContent = at.hidden
      ? "Counted from the end of the last run, whatever started it."
      : [elsewhere(minutes(time.value)), unit.value === "month" && day.valueAsNumber > 28 ? "Shorter months use their last day." : null]
          .filter(Boolean)
          .join(" ");
  };
  show();

  return {
    content: [h("div", { class: "sentence" }, "Every", count, unit, onWeekday, onDay, at), note],
    changed: show,
    read: () => ({
      type: "every",
      count: count.valueAsNumber,
      unit: unit.value,
      ...(at.hidden ? {} : { atMinute: minutes(time.value) }),
      ...(onWeekday.hidden ? {} : { weekday: Number(weekday.value) }),
      ...(onDay.hidden ? {} : { day: day.valueAsNumber }),
    }),
  };
}

function startupFields(trigger) {
  const delay = waitInput("Minutes to wait", trigger.delayMinutes);
  return {
    content: [h("div", { class: "sentence" }, delay, "minutes after the server starts")],
    read: () => ({ type: "startup", delayMinutes: delay.valueAsNumber }),
  };
}

function afterFields(trigger, { others }) {
  const task = select("Task to follow", others.map((other) => [other.id, other.title]), trigger.task);
  const delay = waitInput("Minutes to wait", trigger.delayMinutes);
  return {
    content: [
      h("div", { class: "sentence" }, "After", task, "wait", delay, "minutes"),
      h("p", { class: "hint", text: "Only after a run that went through. A failed one starts nothing." }),
    ],
    read: () => ({ type: "afterTask", task: task.value, delayMinutes: delay.valueAsNumber }),
  };
}

function eventFields(trigger, { vocabulary }) {
  /* The API takes exact kinds too. One set there is listed as it is, so saving
     something else here doesn't drop it. */
  const kinds = [...new Set([...vocabulary.eventKinds, ...trigger.kinds])];
  const boxes = kinds.map((kind) => h("input", { type: "checkbox", value: kind, checked: trigger.kinds.includes(kind) }));
  const gap = waitInput("Minutes between runs", trigger.minGapMinutes);
  return {
    content: [
      h(
        "div",
        { class: "check-grid", role: "group", "aria-label": "Events that start it" },
        ...boxes.map((box) => h("label", { class: "check" }, box, h("span", { text: family(box.value) }))),
      ),
      h("div", { class: "sentence" }, "At most once every", gap, "minutes"),
      h("p", { class: "hint", text: "With nothing ticked, any event starts it." }),
    ],
    read: () => ({
      type: "onEvent",
      kinds: boxes.filter((box) => box.checked).map((box) => box.value),
      minGapMinutes: gap.valueAsNumber,
    }),
  };
}

function conditionFields(trigger, { vocabulary }) {
  let { metrics } = vocabulary;
  const current = () => metrics.find((entry) => entry.metric === metric.value);

  const metric = select("What to watch", metrics.map((entry) => [entry.metric, upper(entry.label)]), trigger.metric);
  const comparison = select("Above or below", [["above", "is above"], ["below", "is below"]], trigger.comparison);
  const amount = numberInput("Limit", 0, 0, 1_000_000_000);
  const size = select("Size unit", [[MB, "MB"], [GB, "GB"]], GB);
  const gap = waitInput("Minutes between runs", trigger.minGapMinutes);
  const now = h("span", { class: "small faint" });

  /* A size is shown to one decimal. Left alone, it is saved as it was and not
     as it was rounded. */
  let shown;
  const showValue = (value) => {
    const { bytes } = current();
    size.hidden = !bytes;
    size.value = value >= GB || value === 0 ? GB : MB;
    amount.value = bytes ? Math.round((value / size.value) * 10) / 10 : value;
    amount.step = bytes ? "any" : 1;
    amount.max = bytes ? 100_000 : 1_000_000_000;
    shown = { value, amount: amount.value, size: size.value };
  };
  const showNow = () => {
    const { bytes, now: reading } = current();
    now.textContent = `now ${bytes ? fmt.bytes(reading) : fmt.number(reading)}`;
  };
  metric.addEventListener("change", () => {
    comparison.value = current().comparison;
    showValue(threshold(current()));
    showNow();
  });
  showValue(trigger.value);
  showNow();

  return {
    content: [
      h("div", { class: "sentence" }, "When", metric),
      h("div", { class: "sentence" }, comparison, amount, size, now),
      h("div", { class: "sentence" }, "At most once every", gap, "minutes"),
    ],
    refresh: (vocabulary) => {
      metrics = vocabulary.metrics;
      showNow();
    },
    read: () => ({
      type: "condition",
      metric: metric.value,
      comparison: comparison.value,
      value:
        amount.value === shown.amount && size.value === shown.size
          ? shown.value
          : Math.round(amount.valueAsNumber * (current().bytes ? Number(size.value) : 1)),
      minGapMinutes: gap.valueAsNumber,
    }),
  };
}

// -------------------------------------------------------------------- controls

function numberInput(label, value, min, max) {
  return h("input", { class: "input", type: "number", required: true, "aria-label": label, min, max, step: 1, value });
}

/** The server takes waits of up to a week. */
const waitInput = (label, value = 0) => numberInput(label, value, 0, WEEK_MINUTES);

function select(label, options, value) {
  const node = h("select", { class: "select", "aria-label": label }, ...options.map(([id, text]) => h("option", { value: id, text })));
  /* A task that a later version removed: show what is stored, not nothing. */
  if (!options.some(([id]) => String(id) === String(value))) node.append(h("option", { value, text: value }));
  node.value = value;
  return node;
}

function clock(minute) {
  return [Math.floor(minute / 60), minute % 60].map((part) => String(part).padStart(2, "0")).join(":");
}

/** "03:30" as minutes into the day, null for an empty box. */
function minutes(value) {
  const [hour, minute] = value.split(":").map(Number);
  return minute === undefined ? null : hour * 60 + minute;
}

/** What a UTC time is on the reader's own clock. */
function elsewhere(minute) {
  if (minute === null) return null;
  const at = new Date();
  at.setUTCHours(0, minute, 0, 0);
  if (!at.getTimezoneOffset()) return "UTC is the same as your clock.";
  const here = Date.UTC(at.getFullYear(), at.getMonth(), at.getDate());
  const there = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  const shift = here < there ? " the day before" : here > there ? " the day after" : "";
  return `That is ${fmt.clock(at)}${shift} where you are.`;
}

// ------------------------------------------------------------------------ form

/**
 * The list of triggers of one task, as a form.
 *
 * `onChange` runs after every edit. In what it returns: `value` is what the
 * controls say and `dirty` whether that differs from what is stored.
 * `adopt(stored)` shows what the server has unless there are edits, and
 * `replace(stored)` shows it regardless. `saved(sent, stored)` makes a sent
 * value the new baseline. `check()` marks what can't be saved, puts the focus
 * on it and says whether all of it can. `refresh` takes new readings.
 */
export function triggerEditor({ vocabulary, owner, onChange }) {
  const context = { vocabulary, others: vocabulary.tasks.filter((task) => task.id !== owner) };
  const most = vocabulary.limits.maxTriggers;

  let rows = [];
  let base = "[]";
  let adopted = null;

  const list = h("div", { class: "fields" });
  const none = h("p", { class: "dim small", text: "Nothing starts this on its own. It runs only when you press Run now." });

  const kind = select(null, KINDS.map((entry) => [entry.type, entry.label]), KINDS[0].type);
  const add = button("Add", {
    icon: "plus",
    onclick: () => {
      if (rows.length >= most) return;
      const row = triggerRow(KINDS.find((entry) => entry.type === kind.value).blank(context), context, handlers);
      rows.push(row);
      list.append(row.node);
      settle();
      row.node.querySelector("input, select").focus();
    },
  });
  const full = h("p", { class: "hint", text: `A task can have at most ${most} triggers.` });
  const adding = field("Add a trigger", h("div", { class: "row" }, kind, add));
  adding.append(full);

  const handlers = {
    onChange,
    onRemove: (row) => {
      const at = rows.indexOf(row);
      rows.splice(at, 1);
      (rows[Math.min(at, rows.length - 1)]?.remove ?? add).focus();
      row.node.remove();
      settle();
    },
  };

  /** After the number of rows changed. */
  function settle() {
    if (rows.length) none.remove();
    else list.append(none);
    add.setAttribute("aria-disabled", String(rows.length >= most));
    full.hidden = rows.length < most;
    onChange();
  }

  const value = () => rows.map((row) => row.read());
  const dirty = () => JSON.stringify(value()) !== base;

  function replace(stored) {
    rows = stored.map((trigger) => triggerRow(trigger, context, handlers));
    /* What the controls make of it, so a default they fill in is no edit. */
    base = JSON.stringify(value());
    adopted = JSON.stringify(stored);
    fill(list, rows.map((row) => row.node));
    settle();
  }

  return {
    node: h("div", { class: "fields" }, list, adding),

    get value() {
      return value();
    },
    get dirty() {
      return dirty();
    },

    adopt(stored) {
      if (JSON.stringify(stored) !== adopted && !dirty()) replace(stored);
    },
    replace,

    saved(sent, stored) {
      base = JSON.stringify(sent);
      adopted = JSON.stringify(stored);
      onChange();
    },

    check() {
      const wrong = rows.map((row) => row.check()).filter(Boolean);
      wrong[0]?.focus();
      return !wrong.length;
    },

    refresh(next) {
      for (const row of rows) row.refresh?.(next);
    },
  };
}

function triggerRow(trigger, context, { onChange, onRemove }) {
  const kind = KINDS.find((entry) => entry.type === trigger.type);
  const { content, read, changed, refresh } = kind
    ? kind.build(trigger, context)
    : { content: [h("p", { class: "hint", text: "This panel can’t edit this kind of trigger. It stays as it is." })], read: () => trigger };

  const label = kind?.label ?? upper(trigger.label ?? trigger.type);
  const remove = iconButton("trash-2", "Remove this trigger", { small: true, danger: true, onclick: () => onRemove(row) });
  const problem = h("p", { class: "small bad", role: "alert", hidden: true });

  /** Marks the first control that can't be saved, and returns it. */
  const check = () => {
    const inputs = [...node.querySelectorAll("input")].filter((input) => !input.closest("[hidden]"));
    const wrong = inputs.find((input) => !input.checkValidity());
    for (const input of inputs) input.removeAttribute("aria-invalid");
    wrong?.setAttribute("aria-invalid", "true");
    problem.hidden = !wrong;
    problem.textContent = wrong ? explain(wrong) : "";
    return wrong;
  };

  const node = h(
    "div",
    {
      class: "field",
      /* Typing "30" passes through "3". What is wrong is said once the field
         is left, and taken back as soon as it is right. */
      oninput: () => {
        changed?.();
        if (!problem.hidden) check();
        onChange();
      },
      onchange: () => {
        changed?.();
        check();
        onChange();
      },
    },
    h("div", { class: "row" }, h("b", { text: label }), h("div", { class: "push" }, remove)),
    ...content,
    problem,
  );

  const row = { node, read, check, refresh, remove };
  return row;
}

function explain(input) {
  if (input.type === "time") return "Enter a time of day";
  const whole = input.step === "1" ? "whole number" : "number";
  return `Enter a ${whole} from ${fmt.number(input.min)} to ${fmt.number(input.max)}`;
}
