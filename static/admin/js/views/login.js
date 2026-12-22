/** The sign-in screen. Not routed: main.js shows it when there is no session. */

import { h, mark } from "/assets/shared/js/dom.js";
import { api } from "/assets/shared/js/api.js";
import { button, field } from "/assets/shared/js/components/ui.js";

/** `message` says why the screen is back, after a session ran out. */
export function login({ onSuccess, message = "" }) {
  const password = h("input", {
    class: "input",
    type: "password",
    autofocus: true,
    required: true,
    autocomplete: "current-password",
  });
  const error = h("p", { class: "error", role: "alert", text: message });
  const submit = button("Sign in", { kind: "primary" });
  submit.type = "submit";

  return h(
    "div",
    { class: "gate" },
    h(
      "div",
      { class: "gate-in" },
      mark(32),
      h("div", {}, h("h1", { text: "Hydra Server" }), h("p", { class: "intro", text: "Sign in to the admin panel" })),
      h(
        "form",
        {
          onsubmit: async (event) => {
            event.preventDefault();
            if (submit.getAttribute("aria-busy")) return;
            error.textContent = "";
            submit.setAttribute("aria-busy", "true");
            try {
              await api.post("/admin/api/login", { password: password.value });
              onSuccess();
            } catch (failure) {
              error.textContent = failure.message;
              password.select();
            } finally {
              submit.removeAttribute("aria-busy");
            }
          },
        },
        field("Password", password),
        error,
        submit,
      ),
      h("p", { class: "foot" }, "The password is the server’s ", h("span", { class: "mono", text: "HYDRA_ADMIN_PASSWORD" }), " setting"),
    ),
  );
}

/** The panel is switched off on this server, so a password can't help. */
export function disabled(message) {
  return h(
    "div",
    { class: "gate" },
    h("div", { class: "gate-in" }, mark(32), h("div", {}, h("h1", { text: "The admin panel is off" }), h("p", { class: "intro", text: message }))),
  );
}
