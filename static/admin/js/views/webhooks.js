/** Where the server sends a message when something happens. */

import { h, fill } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api } from "/assets/shared/js/api.js";
import {
  act,
  ago,
  bound,
  button,
  checkField,
  confirm,
  empty,
  facts,
  field,
  iconButton,
  notice,
  openDrawer,
  section,
  toggle,
  trouble,
  twoLines,
} from "/assets/shared/js/components/ui.js";
import { FAMILIES } from "/assets/shared/js/components/events.js";
import { createTable, fold } from "/assets/shared/js/components/table.js";

/* FAILURE_LIMIT in src/webhooks.rs. */
const FAILURE_LIMIT = 20;

const FORMATS = {
  json: {
    name: "JSON",
    hint: "The whole event, for Home Assistant, n8n or a script of your own. “What gets sent” on this screen has an example.",
  },
  discord: {
    name: "Discord message",
    hint: "One line of text per event. Use a webhook URL from the settings of a Discord channel, under Integrations.",
  },
  slack: {
    name: "Slack message",
    hint: "One line of text per event. Use the URL of an incoming webhook from Slack.",
  },
};

const SEVERITIES = { info: "Everything", warning: "Warnings and critical", critical: "Critical only" };

export default {
  title: "Webhooks",

  create(ctx) {
    let kinds = [];
    /* What the last test of a webhook said, by id. Shown in its row until
       something newer is sent there. */
    const tests = new Map();

    const note = h("span");
    const stopped = stoppedNotice();
    const table = createTable({
      label: "Webhooks",
      columns: columns(ctx, tests, (row) => openEditor(ctx, kinds, row)),
      onRow: (row) => openEditor(ctx, kinds, row),
      empty: () => empty("No webhooks yet", "Add one to get a message in Discord, in Slack or in your own tool whenever something happens here."),
    });

    return {
      node: h(
        "div",
        { class: "stack" },
        section(
          {
            title: "Endpoints",
            note,
            actions: button("Add webhook", { kind: "primary", icon: "plus", onclick: () => openEditor(ctx, kinds) }),
            lead: "The server sends events to these addresses as they happen: a Discord or Slack channel, a homelab notifier, or anything else that takes a POST.",
          },
          stopped.node,
          table.node,
        ),
        payload(),
      ),

      async load({ signal }) {
        const data = await api.get("/admin/api/webhooks", null, { signal });
        kinds = data.kinds;
        note.textContent = data.webhooks.length ? fmt.plural(data.webhooks.length, "webhook") : "";
        stopped.update(data.webhooks.filter(switchedItselfOff));
        table.update({ rows: data.webhooks.map((row) => ({ ...row, test: latestTest(tests, row) })) });
      },
    };
  },
};

const pathOf = (row) => `/admin/api/webhooks/${encodeURIComponent(row.id)}`;

/** Its name, or the host it goes to. */
function nameOf(row) {
  if (row.label) return row.label;
  try {
    return new URL(row.url).host;
  } catch {
    return row.url;
  }
}

const switchedItselfOff = (row) => !row.enabled && row.failureCount >= FAILURE_LIMIT;

/**
 * Why a delivery failed, for people. The HTTP client puts the whole address in
 * its message, and an address with a token in it is as good as a password.
 */
function reason(error) {
  const text = error.replace(/ for url \(.*\)/, "").trim();
  if (text === "error sending request") return NO_ANSWER;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
const NO_ANSWER = "No answer";

const inARow = (count) => (count > 1 ? `Failed ${fmt.number(count)} times in a row` : "Failed");

// ------------------------------------------------------------------- list

function columns(ctx, tests, edit) {
  return [
    {
      key: "endpoint",
      label: "Endpoint",
      min: 168,
      render: (row) => {
        const address = h("span", { class: "mono", text: row.url });
        const wrong = switchedItselfOff(row) ? trouble("Switched itself off", "bad") : row.lastError ? trouble(inARow(row.failureCount)) : null;
        return twoLines(h("b", { text: nameOf(row) }), wrong ? fold("delivery", wrong, address) : address, { title: row.url });
      },
    },
    {
      key: "sends",
      label: "Sends",
      width: 248,
      drop: 2,
      render: (row) => {
        const families = row.kinds.length ? listed(row.kinds) : "Every event";
        const format = FORMATS[row.format]?.name ?? row.format;
        return twoLines(families, row.minSeverity === "info" ? format : `${format}, ${SEVERITIES[row.minSeverity].toLowerCase()}`, { title: families });
      },
    },
    { key: "delivery", label: "Last delivery", width: 244, drop: 1, render: lastDelivery },
    { key: "count", label: "Delivered", num: true, width: 112, drop: 3, render: (row) => fmt.number(row.deliveredCount) },
    {
      key: "enabled",
      label: "On",
      width: 52,
      render: (row) => {
        const { node } = toggle({
          label: `Send events to ${nameOf(row)}`,
          checked: row.enabled,
          onChange: async (enabled, control) => {
            const { ok } = await act(
              control,
              async () => {
                /* A switch saves the whole webhook. Start from what is stored
                   now, not from a list that may be hours old. */
                const stored = await api.get(pathOf(row));
                return api.put(pathOf(row), { ...stored, enabled });
              },
              { done: enabled ? `${nameOf(row)} is on` : `${nameOf(row)} is off, nothing is sent to it` },
            );
            if (ok) ctx.refresh();
          },
        });
        /* Off the text baseline, in the middle of the row like the buttons. */
        node.style.display = "block";
        return node;
      },
    },
    {
      key: "actions",
      label: "",
      className: "actions",
      width: 104,
      render: (row) => [
        iconButton("send", "Send a test", { small: true, act: "test", onclick: (event) => sendTest(row, ctx, tests, event.currentTarget) }),
        iconButton("pencil", "Edit", { small: true, act: "edit", onclick: () => edit(row) }),
        iconButton("trash-2", "Delete", { small: true, danger: true, act: "delete", onclick: (event) => remove(row, ctx, event.currentTarget) }),
      ],
    },
  ];
}

/** "Admin actions, HD screenshots and server" */
function listed(kinds) {
  const names = kinds.map((kind) => FAMILIES[kind]?.[0] ?? kind);
  return fmt.list(names.map((name, index) => (index ? fmt.inSentence(name) : name)));
}

/** When something was last sent there and how it went. */
function lastDelivery(row) {
  const why = row.lastError ? reason(row.lastError) : null;

  if (row.test) {
    return row.test.ok
      ? twoLines("Test arrived", `HTTP ${row.test.status} in ${fmt.number(row.test.elapsedMs)} ms`)
      : twoLines(trouble("Test failed", "bad"), why, { title: why });
  }
  if (switchedItselfOff(row)) {
    return twoLines(trouble("Switched itself off", "bad"), why, { title: why });
  }
  if (why) {
    return twoLines(trouble(inARow(row.failureCount)), [why, ", ", ago(row.lastDeliveryAt)], { title: why });
  }
  return row.lastDeliveryAt ? twoLines(ago(row.lastDeliveryAt), `HTTP ${row.lastStatus}`) : ago(null);
}

/** What to do about the ones that gave up. Drawn again only when that changed,
 *  so a reload doesn't have it read out a second time. */
function stoppedNotice() {
  const node = h("div", { hidden: true, style: { marginBottom: "12px" } });
  let shown = "[]";

  return {
    node,
    update(rows) {
      const next = JSON.stringify(rows.map((row) => [nameOf(row), row.failureCount, row.lastError]));
      if (next === shown) return;
      shown = next;
      node.hidden = !rows.length;
      if (!rows.length) return node.replaceChildren();

      const [first] = rows;
      const names = fmt.list(rows.map(nameOf));
      const one = rows.length === 1;
      fill(
        node,
        notice({
          tone: "bad",
          title: `${names} switched ${one ? "itself" : "themselves"} off`,
          detail: one
            ? `It failed ${fmt.number(first.failureCount)} times in a row${first.lastError ? `, last with “${reason(first.lastError)}”` : ""}, and nothing has been sent to it since. Fix the address, send a test, then switch it on again.`
            : `Each failed at least ${FAILURE_LIMIT} times in a row, and nothing has been sent to them since. Fix the addresses, send a test, then switch them on again.`,
        }),
      );
    },
  };
}

/**
 * Sends one now. The answer goes in a toast and in the row, where it is still
 * there after the toast is gone.
 */
async function sendTest(row, ctx, tests, control) {
  const name = nameOf(row);
  let result = null;

  await act(
    control,
    async () => {
      try {
        result = await api.post(`${pathOf(row)}/test`);
      } catch (error) {
        /* 400 is the address not answering. Anything else is about this
           server, and says nothing about the webhook. */
        if (error.status !== 400) throw error;
        result = { ok: false };
        const why = reason(error.message.replace(/^Delivery failed: /, ""));
        throw new Error(why === NO_ANSWER ? `${name} didn’t answer the test` : `The test didn’t reach ${name}. ${why}`);
      }
      if (!result.ok) throw new Error(`${name} refused the test with HTTP ${result.status}`);
    },
    { done: () => `Test arrived at ${name}${row.enabled ? "" : ", but the webhook is still off"}` },
  );
  if (!result) return;

  tests.set(row.id, { result, at: null });
  ctx.refresh();
}

/** The test, for as long as it is the last thing that was sent. */
function latestTest(tests, row) {
  const test = tests.get(row.id);
  if (!test) return null;
  test.at ??= row.lastDeliveryAt;
  if (test.at === row.lastDeliveryAt) return test.result;
  tests.delete(row.id);
  return null;
}

async function remove(row, ctx, control) {
  const sure = await confirm({
    title: "Delete this webhook?",
    body: `Nothing more is sent to ${nameOf(row)}. ${row.hasSecret ? "Its address and signing secret are" : "Its address is"} removed from this server.`,
    confirmLabel: "Delete",
    danger: true,
  });
  if (!sure) return;

  const { ok } = await act(control, () => api.del(pathOf(row)), { done: "Webhook deleted" });
  if (ok) ctx.refresh();
}

// ------------------------------------------------------------------- form

/** Add and edit are the same form. */
function openEditor(ctx, seen, webhook) {
  const input = (type, props) => h("input", { class: "input", type, autocomplete: "off", spellcheck: "false", ...props });
  const select = (names) => h("select", { class: "select" }, ...Object.entries(names).map(([value, text]) => h("option", { value, text })));

  const label = bound(input("text", { autofocus: !webhook }), webhook?.label ?? "");
  const url = bound(input("url", { placeholder: "https://" }), webhook?.url ?? "");
  const format = bound(select(Object.fromEntries(Object.entries(FORMATS).map(([value, { name }]) => [value, name]))), webhook?.format ?? "json");
  const severity = bound(select(SEVERITIES), webhook?.minSeverity ?? "info");
  const secret = bound(input("password", { autocomplete: "new-password", placeholder: webhook?.hasSecret ? "Unchanged" : null }), "");

  /* Every family this server knows, whatever else is in its history, and what
     this webhook already has: a filter that isn't listed would be lost. */
  const families = [...new Set([...Object.keys(FAMILIES), ...seen, ...(webhook?.kinds ?? [])])].map((kind) => ({
    kind,
    box: bound(h("input", { type: "checkbox" }), webhook?.kinds.includes(kind) ?? false),
  }));

  /* One that is on stays on. One that gave up starts again when it is saved,
     one that was switched off by hand only if asked. */
  const gaveUp = Boolean(webhook && switchedItselfOff(webhook));
  const enable = webhook && !webhook.enabled ? bound(h("input", { type: "checkbox" }), gaveUp) : null;

  const formatHint = h("span");
  const explain = () => (formatHint.textContent = FORMATS[format.input.value].hint);
  format.input.addEventListener("change", explain);
  explain();

  const problem = h("p", { class: "bad small", role: "alert", hidden: true });
  const complain = (text) => {
    problem.textContent = text ?? "";
    problem.hidden = !text;
    if (text) url.input.setAttribute("aria-invalid", "true");
    else url.input.removeAttribute("aria-invalid");
  };
  url.input.addEventListener("input", () => complain(null));

  let saved = false;
  const dirty = () => [label, url, format, severity, secret, enable, ...families.map(({ box }) => box)].some((control) => control?.dirty);

  const save = button(webhook ? "Save" : "Add webhook", { kind: "primary" });
  save.type = "submit";

  const submit = async (event) => {
    event.preventDefault();
    const address = url.input.value.trim();
    if (!/^https?:\/\//.test(address) || !url.input.validity.valid) {
      complain("Type the whole address, starting with https:// or http://");
      url.input.focus();
      return;
    }

    const body = {
      label: label.input.value.trim(),
      url: address,
      format: format.input.value,
      minSeverity: severity.input.value,
      kinds: families.filter(({ box }) => box.input.checked).map(({ kind }) => kind),
      enabled: enable ? enable.input.checked : true,
    };
    /* Without the key the server keeps the secret it has. */
    if (secret.input.value) body.secret = secret.input.value;

    const { ok } = await act(save, () => (webhook ? api.put(pathOf(webhook), body) : api.post("/admin/api/webhooks", body)), {
      done: webhook ? "Webhook saved" : "Webhook added",
    });
    if (!ok) return;
    saved = true;
    close();
    ctx.refresh();
  };

  const warnOnUnload = (event) => {
    if (!saved && dirty()) event.preventDefault();
  };
  addEventListener("beforeunload", warnOnUnload);

  const close = openDrawer({
    title: webhook ? nameOf(webhook) : "Add webhook",
    subtitle: webhook ? `Webhook, added ${fmt.date(webhook.createdAt)}` : "It is on as soon as you add it",
    onClose: () => removeEventListener("beforeunload", warnOnUnload),
    beforeClose: (signal) =>
      saved ||
      !dirty() ||
      confirm({
        title: "Discard your changes?",
        body: webhook ? `What you changed for ${nameOf(webhook)} isn’t saved yet.` : "This webhook isn’t added yet.",
        confirmLabel: "Discard",
        danger: true,
        signal,
      }),
    body: h(
      "form",
      { novalidate: true, onsubmit: submit },
      webhook ? health(webhook, gaveUp) : null,
      h(
        "div",
        { class: "fields" },
        field("Name", label.input, "What this panel, History and messages about webhooks call it"),
        field("Address", h("div", { class: "stack", style: { gap: "8px" } }, url.input, problem), "Where events are sent. Use https:// unless it is in your own network"),
        field("Payload", format.input, formatHint),
        field(
          "Signing secret",
          secret.input,
          webhook?.hasSecret
            ? "A secret is set. Leave this empty to keep it, or type a new one"
            : "Optional. Signs every delivery, so the receiver can check that it came from here",
        ),
        field("Severity", severity.input),
        /* The line between fields goes on a box around it: a legend sits on
           its own fieldset’s border. */
        h(
          "div",
          {},
          h(
            "fieldset",
            {},
            h("legend", { style: { padding: 0 }, text: "Events" }),
            h("p", { class: "hint", text: "Tick some to get only those. With none ticked, every event is sent" }),
            h(
              "div",
              { style: { marginTop: "12px", display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(208px, 1fr))", gap: "8px 16px" } },
              ...families.map(familyBox),
            ),
          ),
        ),
        enable ? checkField("Switch it on when I save", enable.input, gaveUp ? "The count of failures starts again" : "It is off now") : null,
      ),
      h("div", { class: "form-actions stays" }, save, button("Cancel", { onclick: () => close() })),
    ),
  });
}

function familyBox({ kind, box }) {
  const [name, about] = FAMILIES[kind] ?? [kind];
  return h("label", { class: "check", title: kind }, box.input, twoLines(name, about));
}

/** How deliveries went so far, above the form. */
function health(webhook, gaveUp) {
  const why = webhook.lastError ? reason(webhook.lastError) : null;
  return h(
    "div",
    { style: { marginBottom: "24px" } },
    facts([
      ["Last delivery", webhook.lastDeliveryAt ? h("span", {}, ago(webhook.lastDeliveryAt), `, ${why ? fmt.inSentence(why) : `HTTP ${webhook.lastStatus}`}`) : ago(null)],
      ["Delivered", `${fmt.number(webhook.deliveredCount)} so far`],
      webhook.failureCount ? ["Failures", gaveUp ? trouble(h("span", { style: { whiteSpace: "normal" }, text: `${fmt.number(webhook.failureCount)} in a row, so it switched itself off` }), "bad") : trouble(`${fmt.number(webhook.failureCount)} in a row`)] : null,
    ]),
  );
}

// ------------------------------------------------------------------- docs

const EXAMPLE = {
  server: { name: "hydra-server", version: "…", publicUrl: "…" },
  event: {
    at: "2026-08-11T10:20:30Z",
    kind: "cloud_save.committed",
    severity: "info",
    actor: "user:1234",
    userId: "1234",
    shop: "steam",
    objectId: "440",
    summary: "Synced a cloud save (v3, 12 files)",
    detail: { version: 3, fileCount: 12 },
    sizeBytes: 8402931,
  },
};

/** For whoever writes the other end. */
function payload() {
  return section(
    { title: "What gets sent" },
    h(
      "div",
      { class: "halves", style: { gap: "24px 32px" } },
      facts([
        ["JSON", "The whole event, as in the example. A field that doesn’t apply to an event is null."],
        ["Discord, Slack", "One line of text: how serious it is, the kind of event and its summary. A name in it can’t ping anyone on Discord."],
        [
          "Signature",
          h(
            "span",
            {},
            "With a signing secret, every delivery has the header ",
            h("span", { class: "mono nowrap", text: "X-Hydra-Signature" }),
            ". Its value is ",
            h("span", { class: "mono", text: "sha256=" }),
            " and the HMAC-SHA256 of the body in hex. A receiver that knows the secret can work out the same value and compare.",
          ),
        ],
        [
          "Failures",
          `An address has 10 seconds to answer with a 2xx status. After ${FAILURE_LIMIT} failures in a row the webhook switches itself off. Switching it on again, or saving it, starts the count over.`,
        ],
      ]),
      h("pre", { class: "code mono", text: JSON.stringify(EXAMPLE, null, 2) }),
    ),
  );
}
