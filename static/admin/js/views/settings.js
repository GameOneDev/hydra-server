/** Runtime settings: environment default, saved override, value in force. */

import { h, icon } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";
import { api } from "/assets/shared/js/api.js";
import { card, pill, confirm, toast } from "/assets/shared/js/components/ui.js";

const GIB = 2 ** 30;

export default {
  title: "Settings",
  subtitle: "Applied immediately and kept across restarts",

  async render(ctx) {
    const data = await api.get("/admin/api/settings");

    const quota = h("input", {
      class: "input",
      type: "number",
      min: "0",
      step: "0.1",
      value: data.current.maxBytesPerUser ? +(data.current.maxBytesPerUser / GIB).toFixed(2) : 0,
    });
    const backups = h("input", {
      class: "input",
      type: "number",
      min: "1",
      step: "1",
      value: data.current.backupsPerGameLimit,
    });
    const allowed = h("input", {
      class: "input",
      type: "text",
      placeholder: "ids or usernames, comma separated",
      value: data.current.allowedUsers.join(", "),
    });
    /* Ids, as stored. Names are shown beside the field; a username typed
       here is turned into its account's id when saved. */
    const initialAdmins = data.admins.panel.map((admin) => admin.id).join(", ");
    const admins = h("input", {
      class: "input",
      type: "text",
      placeholder: "usernames or ids, comma separated",
      value: initialAdmins,
    });
    const autoDelete = h("input", { type: "checkbox", checked: data.current.autoDeleteSaves });
    /* Empty when no minimum is configured: /capabilities then reports the
       floor, but /health never warns (see the hint below). */
    const initialMinimum = data.current.launcherMinimumSet ? data.current.launcherMinimum : "";
    const initialRecommended = data.current.launcherRecommended || "";
    const launcherMinimum = h("input", {
      class: "input mono",
      type: "text",
      placeholder: `none (${data.launcher.floor}, the floor)`,
      value: initialMinimum,
    });
    const launcherRecommended = h("input", {
      class: "input mono",
      type: "text",
      placeholder: "none",
      value: initialRecommended,
    });
    const allowBelowFloor = h("input", {
      type: "checkbox",
      checked: data.current.launcherAllowBelowFloor,
    });

    const save = async (event) => {
      const button = event.target;
      button.disabled = true;
      /* Launcher fields go only when changed, so saving the quota doesn't
         copy the environment's launcher policy (its floor override
         included) into panel overrides. */
      const launcher = {};
      if (launcherMinimum.value.trim() !== initialMinimum) {
        launcher.launcherMinimum = launcherMinimum.value.trim();
      }
      if (launcherRecommended.value.trim() !== initialRecommended) {
        launcher.launcherRecommended = launcherRecommended.value.trim();
      }
      if (allowBelowFloor.checked !== data.current.launcherAllowBelowFloor) {
        launcher.launcherAllowBelowFloor = allowBelowFloor.checked;
      }
      /* Likewise the admin list: only an edit is checked and saved. */
      const adminUsers = admins.value.split(",").map((entry) => entry.trim()).filter(Boolean);
      if (adminUsers.join(", ") !== initialAdmins) launcher.adminUsers = adminUsers;
      try {
        await api.put("/admin/api/settings", {
          maxBytesPerUser: Math.max(0, Math.round(Number(quota.value || 0) * GIB)),
          backupsPerGameLimit: Number(backups.value || 1),
          autoDeleteSaves: autoDelete.checked,
          allowedUsers: allowed.value.split(",").map((entry) => entry.trim()).filter(Boolean),
          ...launcher,
        });
        toast("Settings saved — in force now", "good");
        ctx.refresh();
      } catch (error) {
        toast(error.message, "critical");
      } finally {
        button.disabled = false;
      }
    };

    const reset = async () => {
      const ok = await confirm({
        title: "Clear panel overrides?",
        body: "Every setting goes back to the value from the server environment and a launcher floor override made here is cleared. Admin accounts are kept: remove them from the admin list if you mean to.",
        confirmLabel: "Reset",
      });
      if (!ok) return;
      try {
        await api.del("/admin/api/settings");
        toast("Overrides cleared", "good");
        ctx.refresh();
      } catch (error) {
        toast(error.message, "critical");
      }
    };

    return h(
      "div",
      { class: "grid split" },
      card({
        title: "Limits and access",
        subtitle: data.overrides.length ? "overridden here" : "using environment values",
        body: h(
          "div",
          { class: "card-body", style: { display: "grid", gap: "16px" } },
          floorAlert(data),
          field(
            "Per-user storage quota (GiB)",
            quota,
            `0 means unlimited. Environment default: ${fmt.quota(data.defaults.maxBytesPerUser)}.`,
          ),
          field(
            "Legacy backups kept per game",
            backups,
            `Frozen backups are exempt. Environment default: ${data.defaults.backupsPerGameLimit}. Cloud Save V2 keeps one snapshot per game regardless.`,
          ),
          checkField(
            "Delete a save the launcher replaces",
            autoDelete,
            `When Off, the previous cloud save version of a game is kept instead of being deleted. Environment default: ${data.defaults.autoDeleteSaves ? "on" : "off"}.`,
          ),
          field(
            "Allowed users",
            allowed,
            data.defaults.allowedUsers.length
              ? `Environment default: ${data.defaults.allowedUsers.join(", ")}.`
              : "Empty means everyone with a valid official Hydra login may use this server.",
          ),
          h(
            "div",
            { class: "field" },
            h("label", { text: "Admin accounts" }),
            admins,
            data.admins.panel.length ? adminList(data.admins.panel) : null,
            data.admins.environment.length
              ? h(
                  "div",
                  { class: "stack", style: { gap: "4px" } },
                  h("span", { class: "hint", text: "Always admins (HYDRA_ADMIN_USERS, can't be removed here):" }),
                  adminList(data.admins.environment, true),
                )
              : null,
            h("span", {
              class: "hint",
              text: "Hydra accounts that can open this panel from the launcher, without a password, and sign in to it as themselves: what they do is recorded under their name. Type a username of someone who has used this server, or their id from the Users screen; it is saved as the id, because usernames can change hands. Taking someone off the list ends their open session immediately. Admins can use the server even when Allowed users leaves them out.",
            }),
            data.admins.passwordEnabled
              ? null
              : h("span", { class: "hint", text: "There is no HYDRA_ADMIN_PASSWORD, so this list (with HYDRA_ADMIN_USERS) is the only way in: it can't be left empty." }),
          ),
          field(
            "Minimum launcher version",
            launcherMinimum,
            `Launchers older than this are told to update. Empty: no minimum (launchers read the floor, ${data.launcher.floor}, and none is warned). This server serves ${data.launcher.floor} and later correctly. Environment default: ${data.defaults.launcherMinimumSet ? data.defaults.launcherMinimum : "none"}.`,
          ),
          h(
            "div",
            { class: "alert warning" },
            icon("warning", 18),
            h("div", {
              class: "detail",
              text: "Setting a minimum cuts older launchers off. 4.x launchers, and 5.x ones before the version check, read the update notice as a failed server check: every self-hosted feature (cloud saves, hidden games, achievements, HD screenshots and more) switches off for them, and their souvenirs go to official Hydra, until they update. Make sure your members can update first.",
            }),
          ),
          field(
            "Recommended launcher version",
            launcherRecommended,
            `Optional. Launchers older than this are asked to update soon. Never below the minimum. Environment default: ${data.defaults.launcherRecommended || "none"}.`,
          ),
          checkField(
            "Allow launchers below the server's floor",
            allowBelowFloor,
            `Lets the minimum go below ${data.launcher.floor}. Environment default: ${data.defaults.launcherAllowBelowFloor ? "on" : "off"}.`,
          ),
          h(
            "div",
            { class: "alert critical" },
            icon("warning", 18),
            h("div", {
              class: "detail",
              text: `Launchers older than ${data.launcher.floor} are not served correctly by this server and may fail silently: cloud saves, download sources and other features. Only allow them if you know which launchers your members run.`,
            }),
          ),
          h(
            "div",
            { class: "row", style: { gap: "8px" } },
            h("button", { class: "btn primary", text: "Save changes", onclick: save }),
            h("button", { class: "btn", text: "Reset to environment", onclick: reset }),
          ),
        ),
      }),
      h(
        "div",
        { class: "grid" },
        card({
          title: "In force",
          body: h(
            "div",
            { class: "card-body" },
            h(
              "dl",
              { class: "kv" },
              h("dt", { text: "Quota" }),
              h("dd", {}, fmt.quota(data.current.maxBytesPerUser), source(data, "max_bytes_per_user")),
              h("dt", { text: "Backups per game" }),
              h("dd", {}, String(data.current.backupsPerGameLimit), source(data, "backups_per_game_limit")),
              h("dt", { text: "Delete replaced saves" }),
              h(
                "dd",
                {},
                data.current.autoDeleteSaves ? "yes" : "no — older versions are kept",
                source(data, "auto_delete_saves"),
              ),
              h("dt", { text: "Allowed users" }),
              h(
                "dd",
                {},
                data.current.allowedUsers.length ? data.current.allowedUsers.join(", ") : "everyone",
                source(data, "allowed_users"),
              ),
              h("dt", { text: "Admin accounts" }),
              h(
                "dd",
                {},
                data.admins.environment.length + data.admins.panel.length
                  ? [...data.admins.environment, ...data.admins.panel].map(adminName).join(", ")
                  : "none",
                source(data, "admin_users"),
              ),
              h("dt", { text: "Password sign-in" }),
              h("dd", {}, data.admins.passwordEnabled ? "on (HYDRA_ADMIN_PASSWORD)" : "off"),
              h("dt", { text: "Minimum launcher" }),
              h(
                "dd",
                {},
                h("span", {
                  class: "mono small",
                  text: data.current.launcherMinimumSet ? data.current.launcherMinimum : `none (floor ${data.launcher.floor})`,
                }),
                data.launcher.floorOverridden ? pill("below floor", "critical") : null,
                source(data, "launcher_minimum"),
              ),
              h("dt", { text: "Recommended launcher" }),
              h(
                "dd",
                {},
                h("span", { class: "mono small", text: data.current.launcherRecommended || "none" }),
                source(data, "launcher_recommended"),
              ),
              h("dt", { text: "Launcher floor" }),
              h("dd", {}, h("span", { class: "mono small", text: data.launcher.floor }), pill("built in")),
            ),
          ),
        }),
        card({
          title: "Environment",
          subtitle: "read-only — set before the server starts",
          body: h(
            "div",
            { class: "card-body" },
            h(
              "dl",
              { class: "kv" },
              h("dt", { text: "Public URL" }),
              h("dd", { class: "mono small", text: data.environment.publicUrl }),
              h("dt", { text: "Bind address" }),
              h("dd", { class: "mono small", text: data.environment.bind }),
              h("dt", { text: "Official Hydra API" }),
              h("dd", { class: "mono small", text: data.environment.officialApiUrl }),
              h("dt", { text: "Data directory" }),
              h("dd", { class: "mono small", text: data.environment.dataDir }),
            ),
          ),
        }),
        proxyCard(data.proxy),
      ),
    );
  },
};

/**
 * What the server made of this very request.
 *
 * Behind a proxy every address it records is a header's word, and the failure
 * is silent: sign-ins get logged from the proxy and one visitor's fumbled
 * password locks out everyone. This is the screen that says which address
 * won and why.
 */
function proxyCard(proxy) {
  if (!proxy) return null;

  const rows = [
    ["Your address", h("span", { class: "mono small", text: proxy.clientIp })],
    ["Taken from", h("span", { class: "mono small", text: proxy.source })],
    ["Connection from", h("span", { class: "mono small", text: proxy.peer })],
    [
      "Proxy headers",
      proxy.trustProxyHeaders ? pill("trusted", "good") : pill("ignored", "warning"),
    ],
  ];

  if (proxy.trustProxyHeaders && proxy.header) {
    rows.push(["Configured header", h("span", { class: "mono small", text: proxy.header })]);
  }
  if (proxy.trustProxyHeaders && !proxy.header) {
    rows.push([
      "Forwarded-for hops",
      h("span", { class: "mono small", text: String(proxy.hops) }),
    ]);
  }

  return card({
    title: "Client addresses",
    subtitle: "as seen on this request",
    body: h(
      "div",
      { class: "card-body", style: { display: "grid", gap: "14px" } },
      proxy.ignoringHeaders
        ? h(
            "div",
            { class: "alert warning" },
            icon("warning", 18),
            h(
              "div",
              { class: "stack", style: { flex: 1 } },
              h("div", { class: "title", text: "A proxy is forwarding to this server, but its headers are ignored" }),
              h("div", {
                class: "detail",
                text: "Every sign-in is being recorded from the proxy's address, and one visitor's failed attempts lock out everyone behind it. Set HYDRA_TRUST_PROXY_HEADERS=true — but only once the proxy is the sole way in, since the headers are forgeable by anything that can reach this server directly.",
              }),
            ),
          )
        : null,
      h(
        "dl",
        { class: "kv" },
        ...rows.flatMap(([label, value]) => [h("dt", { text: label }), h("dd", {}, value)]),
      ),
      proxy.observed.length
        ? h(
            "div",
            { class: "stack", style: { gap: "6px" } },
            h("span", { class: "muted small", text: "Headers on this request" }),
            ...proxy.observed.map((header) =>
              h(
                "div",
                { class: "row", style: { gap: "10px", alignItems: "baseline" } },
                h("span", {
                  class: "mono small",
                  style: { color: header.name === proxy.source ? "var(--accent)" : null },
                  text: header.name,
                }),
                h("span", { class: "mono small muted truncate", text: header.value }),
              ),
            ),
          )
        : h("span", {
            class: "muted small",
            text: "No forwarding headers arrived — this request reached the server directly.",
          }),
    ),
  });
}

/**
 * Shown for as long as the minimum launcher sits below the server's floor,
 * whoever set it, so an override is never forgotten.
 */
function floorAlert(data) {
  if (!data.launcher.floorOverridden) return null;

  return h(
    "div",
    { class: "alert critical" },
    icon("warning", 18),
    h(
      "div",
      { class: "stack", style: { flex: 1 } },
      h("div", {
        class: "title",
        style: { color: "var(--critical)" },
        text: `Floor overridden: minimum ${data.current.launcherMinimum} is below the safe ${data.launcher.floor}`,
      }),
      h("div", {
        class: "detail",
        text: data.launcher.floorOverriddenByEnvironment
          ? "Launchers in between are not told to update and may fail silently. The override comes from the server environment (HYDRA_LAUNCHER_ALLOW_BELOW_FLOOR with a low HYDRA_LAUNCHER_MINIMUM): Reset to environment won't clear it. Raise the minimum here, or restart the server without those variables."
          : "Launchers in between are not told to update and may fail silently. Raise the minimum, or Reset to environment, to clear it.",
      }),
    ),
  );
}

function adminName(admin) {
  return admin.displayName || admin.username || admin.id;
}

/** Admin accounts with names where the server knows them. */
function adminList(admins, fixed = false) {
  return h(
    "div",
    { class: "row", style: { gap: "6px", flexWrap: "wrap" } },
    ...admins.map((admin) =>
      h(
        "span",
        {
          class: "row",
          style: { gap: "4px" },
          title: admin.known ? `id ${admin.id}` : `id ${admin.id} — hasn't used this server yet`,
        },
        admin.known ? h("a", { href: `#/users/${encodeURIComponent(admin.id)}`, text: adminName(admin) }) : h("span", { class: "mono small", text: admin.id }),
        fixed ? pill("environment") : null,
      ),
    ),
  );
}

/** A field whose control is a checkbox, so the label sits beside it. */
function checkField(label, input, hint) {
  return h(
    "div",
    { class: "field" },
    h("label", { class: "checkline" }, input, h("span", { text: label })),
    h("span", { class: "hint", text: hint }),
  );
}

function field(label, input, hint) {
  return h(
    "div",
    { class: "field" },
    h("label", { text: label }),
    input,
    h("span", { class: "hint", text: hint }),
  );
}

/** Marks which layer a value came from, so nothing is mysterious. */
function source(data, key) {
  const override = data.overrides.find((entry) => entry.key === key);
  return h(
    "span",
    { style: { marginLeft: "8px" } },
    override ? pill(`overridden ${fmt.relative(override.updatedAt)}`, "accent") : pill("from environment"),
  );
}
