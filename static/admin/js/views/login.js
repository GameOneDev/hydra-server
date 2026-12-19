import { h } from "/assets/shared/js/dom.js";
import { api } from "/assets/shared/js/api.js";

const LAUNCHER_HINT =
  "Or open the admin panel from Hydra while signed in to an admin account (HYDRA_ADMIN_USERS, or Settings → Admin accounts).";

function brand() {
  return h(
    "div",
    { class: "row" },
    h("div", { class: "brand-mark", text: "H" }),
    h(
      "div",
      { class: "stack" },
      h("h1", { text: "Hydra Server" }),
      h("span", { class: "muted small", text: "admin console" }),
    ),
  );
}

/**
 * A sign-in screen with nothing to type: the session ended (or never
 * existed) and the way back in is the launcher.
 */
export function closedCard({ title, message, action = null }) {
  return h(
    "div",
    { class: "login-page" },
    h(
      "div",
      { class: "login-card" },
      brand(),
      h("h1", { text: title }),
      h("p", { class: "muted small", style: { margin: 0 }, text: message }),
      action
        ? h("button", { class: "btn", type: "button", text: action.label, onclick: action.onClick })
        : null,
    ),
  );
}

export default {
  title: "Sign in",

  /**
   * `options` is `GET /admin/api/login`: which ways in this server offers.
   * Without a password there is nothing to type here.
   */
  render({ onSuccess, options = { password: true, launcher: false } }) {
    if (!options.password) {
      return closedCard({
        title: "Open the admin panel from Hydra",
        message:
          "This server has no admin password. Open the admin panel from Hydra while signed in to an admin account.",
      });
    }

    const password = h("input", {
      class: "input",
      type: "password",
      placeholder: "Admin password",
      autofocus: true,
      autocomplete: "current-password",
    });
    const error = h("div", { class: "error" });
    const button = h("button", { class: "btn primary", text: "Sign in" });

    const submit = async (event) => {
      event?.preventDefault();
      error.textContent = "";
      button.disabled = true;
      try {
        await api.post("/admin/api/login", { password: password.value });
        onSuccess();
      } catch (failure) {
        error.textContent = failure.message;
        password.select();
      } finally {
        button.disabled = false;
      }
    };

    const form = h(
      "form",
      { class: "login-card", onsubmit: submit },
      brand(),
      error,
      password,
      button,
      h("p", {
        class: "muted small",
        style: { margin: 0 },
        text: "The password is HYDRA_ADMIN_PASSWORD from the server environment.",
      }),
      h("p", { class: "muted small", style: { margin: 0 }, text: LAUNCHER_HINT }),
    );

    return h("div", { class: "login-page" }, form);
  },
};
