/**
 * What the panel can change about the server while it runs, and what it can
 * only show.
 *
 * Every setting has three layers: the value from the environment, one saved
 * here on top of it, and the one in force. The control holds the value in
 * force and the line under it says which layer that is, because "why is the
 * quota 5 GB when the compose file says 20" has no answer otherwise.
 */

import { h, fill } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api } from "/assets/shared/js/api.js";
import { act, ago, bound, button, confirm, facts, notice, section, trouble, withUnit } from "/assets/shared/js/components/ui.js";

const PATH = "/admin/api/settings";
const GB = 2 ** 30;

export default {
  title: "Settings",

  create(ctx) {
    /* The floor belongs to the server, which can be updated while this screen
       is open, so every mention of it is filled in from the answer. */
    const floors = [];
    const floor = () => {
      const node = h("span");
      floors.push(node);
      return node;
    };

    /* How many answers have been put on screen. One that arrives after another
       was shown in the meantime may be the older of the two. */
    let shown = 0;

    const save = async (control, body, done) => {
      const before = shown;
      let refused = null;
      const { ok, value } = await act(
        control,
        () =>
          api.put(PATH, body).catch((error) => {
            /* A value the server won't take is explained in the form, where
               the message stays until it is dealt with. */
            if (error.status !== 400) throw error;
            refused = error.message;
          }),
        { done: (data) => data && done },
      );
      return {
        ok: ok && !refused,
        refused,
        /* Runs once the form has taken note of what was saved. */
        settle() {
          if (before !== shown) return ctx.refresh();
          show(value);
          ctx.refreshChrome();
        },
      };
    };

    const limits = settingsForm({ label: "Save limits", done: "Limits saved, in force now", save, settings: limitSettings() });
    const access = settingsForm({ label: "Save access", done: "Access saved, in force now", save, settings: [allowedUsers()] });
    const launchers = settingsForm({ label: "Save versions", done: "Launcher versions saved, in force now", save, settings: launcherSettings(floor) });
    const forms = [limits, access, launchers];
    const settings = forms.flatMap((form) => form.settings);

    const overridden = h("div", { style: { marginBottom: "32px" } });
    const changedNote = h("span");
    const changed = h("div", { style: { marginBottom: "16px" } });
    const server = h("div");
    const clients = h("div");

    let data = null;
    const saved = () =>
      settings.flatMap((each) => {
        const entry = data.overrides.find(({ key }) => key === each.key);
        return entry ? [{ ...each, savedAt: entry.updatedAt }] : [];
      });

    const reset = button("Reset to environment", {
      icon: "undo-2",
      onclick: async () => {
        if (!saved().length) return;
        const edited = forms.some((form) => form.dirty);
        const sure = await confirm({
          title: "Reset to environment?",
          body: h(
            "div",
            { class: "stack tight", style: { gap: "16px" } },
            h("p", { text: "What was saved here is cleared, and these go back to the values from the server’s environment:" }),
            facts(saved().map(({ label, say }) => [label, say(data.defaults)]), { className: "spread" }),
            edited ? h("p", { text: "The edits you haven’t saved are dropped as well." }) : null,
          ),
          confirmLabel: "Reset",
          danger: true,
        });
        if (!sure) return;

        const { ok, value } = await act(reset, () => api.del(PATH), { done: "Back to the environment’s values" });
        if (!ok) return;
        for (const form of forms) form.revert();
        show(value);
        ctx.refreshChrome();
      },
    });

    const columns = h(
      "div",
      { class: "cols" },
      h(
        "div",
        { class: "stack" },
        section({ title: "Storage limits", note: "for users without limits of their own" }, limits.node),
        section({ title: "Who may use this server" }, access.node),
        section(
          { title: "Launcher versions" },
          h("p", { class: "lead" }, "This server works with launcher ", floor(), " and later. That is its floor: it is built in, and older launchers may fail on this server without saying why."),
          launchers.node,
        ),
      ),
      h(
        "div",
        { class: "stack" },
        section({ title: "Changed in this panel", note: changedNote }, changed, reset),
        section({ title: "This server", note: "from its environment, read at startup" }, server),
        section({ title: "Client addresses", note: "as seen on this request" }, clients),
      ),
    );

    const show = (answer) => {
      shown += 1;
      data = answer;
      for (const node of floors) node.textContent = data.launcher.floor;
      for (const form of forms) form.adopt(data);

      /* The alert sits above everything, and it comes and goes with a save
         further down: what is on screen then has to stay where it is. */
      const top = columns.getBoundingClientRect().top;
      overridden.hidden = !data.launcher.floorOverridden;
      fill(overridden, data.launcher.floorOverridden ? floorAlert(data) : null);
      if (scrollY) scrollBy(0, columns.getBoundingClientRect().top - top);

      const own = saved();
      const list = facts(own.map(({ label, savedAt }) => [label, ago(savedAt)]), { className: "spread" });
      /* The times are short and the names are not, so the names wrap. */
      list.style.gridTemplateColumns = "minmax(0, 1fr) max-content";
      changedNote.textContent = own.length ? fmt.plural(own.length, "setting") : "";
      fill(
        changed,
        own.length ? list : null,
        h("p", {
          class: "small faint",
          style: { marginTop: own.length ? "12px" : null },
          text: own.length
            ? "What is saved here takes precedence over the server’s environment and survives a restart."
            : "Nothing. Every setting has the value from the server’s environment.",
        }),
      );
      reset.setAttribute("aria-disabled", String(!own.length));

      fill(server, environment(data.environment));
      fill(clients, clientAddress(data.proxy));
    };

    const guard = (event) => {
      if (forms.some((form) => form.dirty)) event.preventDefault();
    };
    addEventListener("beforeunload", guard);
    ctx.onLeave(() => removeEventListener("beforeunload", guard));

    return {
      node: h("div", {}, overridden, columns),

      async load({ signal }) {
        const before = shown;
        const answer = await api.get(PATH, null, { signal });
        if (before === shown) show(answer);
      },
    };
  },
};

// ---------------------------------------------------------------- settings

function limitSettings() {
  const quota = h("input", { class: "input", type: "number", min: "0", max: String(2 ** 20), step: "any", required: true });
  const backups = h("input", { class: "input", type: "number", min: "1", max: "1000000", step: "1", required: true });
  const replaced = h(
    "select",
    { class: "select" },
    h("option", { value: "true", text: "Delete the older version" }),
    h("option", { value: "false", text: "Keep the older version" }),
  );

  return [
    setting({
      key: "max_bytes_per_user",
      env: "HYDRA_MAX_BYTES_PER_USER",
      label: "Quota per user",
      about: "How much one user may store in total: saves, custom images, souvenirs and HD screenshots. Uploads that would go over it are refused. 0 means no limit.",
      input: quota,
      control: withUnit(quota, "GB"),
      wrong: "The quota has to be a number of GB, or 0 for no limit",
      show: ({ maxBytesPerUser }) => inGb(maxBytesPerUser),
      /* 0 means no limit, so a tiny quota must not round down to it. */
      send: () => ({ maxBytesPerUser: Number(quota.value) && Math.max(1, Math.round(Number(quota.value) * GB)) }),
      say: ({ maxBytesPerUser }) => fmt.quota(maxBytesPerUser),
    }),
    setting({
      key: "backups_per_game_limit",
      env: "HYDRA_BACKUPS_PER_GAME_LIMIT",
      label: "Backups per game",
      about: "How many save backups a user may keep for one game, frozen ones included. At the limit, new ones are refused. Cloud saves aren’t backups: a game has one in use, whatever this says.",
      input: backups,
      wrong: "Backups per game has to be a whole number, at least 1",
      show: ({ backupsPerGameLimit }) => String(backupsPerGameLimit),
      send: () => ({ backupsPerGameLimit: Number(backups.value) }),
      say: ({ backupsPerGameLimit }) => fmt.number(backupsPerGameLimit),
    }),
    setting({
      key: "auto_delete_saves",
      env: "HYDRA_AUTO_DELETE_SAVES",
      label: "Replaced saves",
      about: "What happens to a cloud or emulation save once the launcher uploads a newer one. An older version that is kept counts toward its owner’s quota until someone deletes it.",
      input: replaced,
      show: ({ autoDeleteSaves }) => String(autoDeleteSaves),
      send: () => ({ autoDeleteSaves: replaced.value === "true" }),
      say: ({ autoDeleteSaves }) => (autoDeleteSaves ? "delete" : "keep"),
    }),
  ];
}

function allowedUsers() {
  const list = h("textarea", {
    class: "input",
    rows: "3",
    placeholder: "Everyone with a Hydra account",
    autocomplete: "off",
    autocapitalize: "off",
    spellcheck: "false",
  });

  return setting({
    key: "allowed_users",
    env: "HYDRA_ALLOWED_USERS",
    label: "Allowed users",
    about: "Hydra user IDs or usernames, separated by commas or one per line. Empty lets in everyone with an official Hydra account. Anyone left out can’t sync or sign in to the portal, but what they stored stays.",
    input: list,
    wide: true,
    show: ({ allowedUsers }) => allowedUsers.join(", "),
    send: () => ({
      allowedUsers: list.value
        .split(/[,\n]/)
        .map((entry) => entry.trim())
        .filter(Boolean),
    }),
    say: ({ allowedUsers }) => allowedUsers.join(", ") || "everyone",
  });
}

function launcherSettings(floor) {
  const version = () => h("input", { class: "input", type: "text", placeholder: "None", autocomplete: "off", spellcheck: "false" });
  const minimum = version();
  const recommended = version();
  const belowFloor = h("input", { type: "checkbox" });

  return [
    setting({
      key: "launcher_minimum",
      env: "HYDRA_LAUNCHER_MINIMUM",
      label: "Minimum launcher version",
      about: ["Launchers older than this are told to update. Empty means no minimum: launchers then read the floor, ", floor(), ", and none is warned."],
      input: minimum,
      /* Without one, the server still names its floor as the minimum. */
      show: ({ launcherMinimum, launcherMinimumSet }) => (launcherMinimumSet ? launcherMinimum : ""),
      send: () => ({ launcherMinimum: minimum.value.trim() }),
      say: ({ launcherMinimum, launcherMinimumSet }) => (launcherMinimumSet ? launcherMinimum : "none"),
      unused: "it is below the floor",
      flag: (data) => (data.launcher.floorOverridden ? trouble("Below the floor", "bad") : null),
      warning: {
        when: () => Boolean(minimum.value.trim()),
        node: notice({
          tone: "warn",
          title: "A minimum cuts older launchers off",
          detail:
            "4.x launchers, and 5.x ones before the version check, read the update notice as a failed server check. Every self-hosted feature (cloud saves, hidden games, achievements, HD screenshots and more) switches off for them, and their souvenirs go to official Hydra, until they update. Make sure your members can update first.",
        }),
      },
    }),
    setting({
      key: "launcher_recommended",
      env: "HYDRA_LAUNCHER_RECOMMENDED",
      label: "Recommended launcher version",
      about: "Optional. Launchers older than this are asked to update soon. It can’t be older than the minimum.",
      input: recommended,
      show: ({ launcherRecommended }) => launcherRecommended ?? "",
      send: () => ({ launcherRecommended: recommended.value.trim() }),
      say: ({ launcherRecommended }) => launcherRecommended ?? "none",
      unused: "it is older than the minimum",
    }),
    setting({
      key: "launcher_allow_below_floor",
      env: "HYDRA_LAUNCHER_ALLOW_BELOW_FLOOR",
      label: "Allow launchers below the server’s floor",
      about: ["The server refuses a minimum below ", floor(), " unless this is on."],
      input: belowFloor,
      control: h("label", { class: "check" }, belowFloor, h("span", {}, "Allow a minimum below ", floor())),
      show: ({ launcherAllowBelowFloor }) => launcherAllowBelowFloor,
      send: () => ({ launcherAllowBelowFloor: belowFloor.checked }),
      say: ({ launcherAllowBelowFloor }) => (launcherAllowBelowFloor ? "on" : "off"),
      warning: {
        when: () => belowFloor.checked,
        node: notice({
          tone: "bad",
          detail: h(
            "span",
            {},
            "Launchers older than ",
            floor(),
            " are not served correctly by this server and may fail silently: cloud saves, download sources and other features. Only allow them if you know which launchers your members run.",
          ),
        }),
      },
    }),
  ];
}

/** Bytes as the number of GB to type, without turning a small quota into 0,
 *  which would read as no limit. */
function inGb(bytes) {
  const value = bytes / GB;
  return String(Number(value < 1 ? value.toPrecision(3) : value.toFixed(2)));
}

/**
 * One setting: what it does, its control, and where the value comes from.
 *
 * `show`, `say` and `send` translate between the server's values and the
 * control: what it holds, the value in words, and the part of the request that
 * saves it. `unused` is why the server would ignore a value saved here.
 * `warning` is a notice that shows while `when()` holds.
 */
function setting({ key, env, label, about, input, control = input, wide = false, wrong, show, send, say, unused, flag, warning }) {
  input.id = `setting-${key}`;
  input.setAttribute("aria-describedby", `${input.id}-about`);
  const field = bound(input, input.type === "checkbox" ? false : input.value);
  const origin = h("div", { class: "hint", title: env });
  let data = null;

  const describe = () => {
    const saved = data.overrides.find((entry) => entry.key === key);
    const flagged = flag?.(data);
    const ignored = unused && saved?.value && saved.value !== show(data.current);
    fill(
      origin,
      flagged ? h("div", {}, flagged) : null,
      h(
        "div",
        {},
        field.dirty ? `In force: ${say(data.current)}. ` : null,
        !saved ? "From the environment" : ignored ? `Set here to ${saved.value}, but not used: ${unused}` : ["Set here ", ago(saved.updatedAt)],
      ),
      saved ? h("div", { text: `The environment says ${say(data.defaults)}` }) : null,
    );
  };

  return {
    key,
    label,
    input,
    wrong,
    say,
    send,
    field,
    node: h(
      "div",
      { class: `setting${wide ? " wide" : ""}` },
      h("div", {}, h("label", { for: input.id }, h("b", { text: label })), h("p", { class: "hint", id: `${input.id}-about` }, about)),
      h("div", { class: "field" }, control, origin),
      warning?.node,
    ),
    adopt(answer) {
      data = answer;
      field.adopt(show(data.current));
    },
    /** Brings what surrounds the control in line with what it holds. */
    sync() {
      describe();
      if (warning) warning.node.hidden = !warning.when();
    },
  };
}

/**
 * A group of settings with one Save.
 *
 * Only what was edited is sent. Anything sent is saved on top of the
 * environment, and saving the quota must not pin the environment's other
 * values here too, least of all its launcher policy.
 */
function settingsForm({ label, done, save, settings }) {
  const submit = button(label);
  submit.type = "submit";
  const unsaved = h("span", { class: "small dim", text: "Unsaved changes" });
  const problem = h("div", { style: { flex: "1 0 100%", marginTop: "8px" } });
  const explain = (message) => {
    problem.hidden = !message;
    fill(problem, message ? notice({ tone: "bad", detail: message }) : null);
  };
  explain(null);

  const edited = () => settings.filter(({ field }) => field.dirty);

  /* Without edits Save is dimmed but stays reachable, so the focus has
     somewhere to be after it is used. */
  const sync = () => {
    const dirty = edited().length > 0;
    submit.classList.toggle("primary", dirty);
    submit.setAttribute("aria-disabled", String(!dirty));
    discard.hidden = !dirty;
    unsaved.hidden = !dirty;
    for (const each of settings) each.sync();
  };

  const revert = () => {
    for (const { field } of settings) field.revert();
    explain(null);
    sync();
  };

  const discard = button("Discard", {
    kind: "quiet",
    onclick: () => {
      revert();
      submit.focus();
    },
  });

  const node = h(
    "form",
    {
      class: "panel",
      novalidate: true,
      oninput: () => {
        explain(null);
        sync();
      },
      onsubmit: async (event) => {
        event.preventDefault();
        const changes = edited();
        if (!changes.length) return;

        const wrong = changes.find(({ input }) => !input.validity.valid);
        if (wrong) {
          explain(wrong.wrong);
          wrong.input.focus();
          return;
        }

        const sent = changes.map(({ input }) => held(input));
        const result = await save(submit, Object.assign({}, ...changes.map(({ send }) => send())), done);
        if (result.refused) explain(result.refused);
        if (!result.ok) return;
        /* What was typed while it was being saved is a new edit. */
        changes.forEach(({ input, field }, index) => {
          if (held(input) === sent[index]) field.saved();
        });
        result.settle();
      },
    },
    h("div", { class: "fields" }, ...settings.map((each) => each.node)),
    h("div", { class: "form-actions" }, submit, discard, unsaved, problem),
  );

  return {
    node,
    settings,
    revert,
    get dirty() {
      return edited().length > 0;
    },
    adopt(data) {
      for (const each of settings) each.adopt(data);
      sync();
    },
  };
}

const held = (input) => (input.type === "checkbox" ? input.checked : input.value);

// ------------------------------------------------------------- this server

/**
 * On top of the screen for as long as the minimum sits below the floor,
 * whoever set it, so an override is never forgotten.
 */
function floorAlert({ current, launcher }) {
  return notice({
    tone: "bad",
    title: `Floor overridden: minimum ${current.launcherMinimum} is below the safe ${launcher.floor}`,
    detail: launcher.floorOverriddenByEnvironment
      ? "Launchers in between are not told to update and may fail silently. The override comes from the server’s environment (HYDRA_LAUNCHER_ALLOW_BELOW_FLOOR with a low HYDRA_LAUNCHER_MINIMUM), so Reset to environment won’t clear it. Raise the minimum here, or restart the server without those variables."
      : "Launchers in between are not told to update and may fail silently. Raise the minimum, or use Reset to environment, to clear it.",
  });
}

const mono = (text, title) => h("span", { class: "mono", title: title ?? null, text });

function environment({ publicUrl, bind, officialApiUrl, dataDir }) {
  return facts([
    ["Public URL", mono(publicUrl, "HYDRA_SERVER_PUBLIC_URL")],
    ["Bind address", mono(bind, "HYDRA_SERVER_BIND")],
    ["Official Hydra API", mono(officialApiUrl, "HYDRA_OFFICIAL_API_URL")],
    ["Data directory", mono(dataDir, "HYDRA_SERVER_DATA_DIR")],
  ]);
}

/**
 * What the server made of this very request.
 *
 * Behind a proxy every address it records is a header's word, and getting it
 * wrong is silent: sign-ins are logged from the proxy, and one visitor's
 * mistyped password locks out everyone. This says which address won and why.
 */
function clientAddress(proxy) {
  const direct = proxy.source === "peer address";
  return h(
    "div",
    { class: "stack tight" },
    proxy.ignoringHeaders
      ? notice({
          tone: "warn",
          title: "A proxy is forwarding to this server, but its headers are ignored",
          detail: h(
            "span",
            { class: "wrap-any" },
            "Every sign-in is recorded from the proxy’s address, and one visitor’s failed attempts lock out everyone behind it. Set ",
            mono("HYDRA_TRUST_PROXY_HEADERS=true"),
            ", but only once the proxy is the sole way in: anything that can reach this server directly can forge these headers.",
          ),
        })
      : null,
    facts([
      ["Your address", mono(proxy.clientIp)],
      ["Taken from", direct ? "The connection itself" : proxy.source],
      ["Connection from", mono(proxy.peer)],
      ["Proxy headers", proxy.trustProxyHeaders ? "Trusted" : "Ignored"],
      proxy.trustProxyHeaders && proxy.header ? ["Configured header", proxy.header] : null,
      proxy.trustProxyHeaders && !proxy.header ? ["Proxy hops", fmt.number(proxy.hops)] : null,
    ]),
    proxy.observed.length
      ? h(
          "div",
          {},
          h("h3", { style: { marginBottom: "8px" }, text: "Headers on this request" }),
          facts(
            proxy.observed.map(({ name, value }) => [
              name,
              h("span", { class: "mono", style: { color: name === proxy.source ? "var(--accent-text)" : null }, text: value }),
            ]),
          ),
        )
      : h("p", { class: "hint", text: "No forwarding headers arrived, so this request reached the server directly." }),
  );
}
