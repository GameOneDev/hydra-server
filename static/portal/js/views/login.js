/**
 * Portal sign-in. Not routed: main.js shows it when there is no session.
 *
 * It asks for the Hydra account a player already has. The server forwards the
 * credentials to the official Hydra API once and keeps only a session of its
 * own. A launcher's access token works too, for servers whose official API
 * takes no passwords.
 */

import { h, mark } from "/assets/shared/js/dom.js";
import { api } from "/assets/shared/js/api.js";
import { act, button, field } from "/assets/shared/js/components/ui.js";

const WAYS = {
  password: {
    other: "Use an access token instead",
    promise: "Your password goes to the official Hydra API to prove who you are. It is never stored here.",
  },
  token: {
    other: "Use your email and password instead",
    promise: "The token goes to the official Hydra API to prove who you are. It is never stored here.",
  },
};

/** `message` says why the screen is back, after a session ran out. */
export function login({ onSuccess, message = "" }) {
  const email = h("input", { class: "input", type: "email", autocomplete: "username", required: true });
  const password = h("input", { class: "input", type: "password", autocomplete: "current-password", required: true });
  const token = h("input", { class: "input", type: "password", autocomplete: "off" });

  const byPassword = h("div", { class: "group" }, field("Email", email), field("Password", password));
  const byToken = h(
    "div",
    { class: "group", hidden: true },
    field(
      "Launcher access token",
      token,
      "If you don’t have one, ask whoever runs this server for a sign-in link.",
    ),
  );

  const error = h("p", { class: "error", role: "alert", text: message });
  const submit = button("Sign in", { kind: "primary" });
  submit.type = "submit";
  const promise = h("p", { class: "foot" });
  const swap = h("button", { type: "button", class: "other", onclick: () => show(way === "token" ? "password" : "token") });

  let way = "password";
  const show = (next, { focus = true } = {}) => {
    way = next;
    byPassword.hidden = way !== "password";
    byToken.hidden = way !== "token";
    /* A hidden field that is still required would block the form in silence. */
    email.required = password.required = way === "password";
    token.required = way === "token";
    swap.textContent = WAYS[way].other;
    promise.textContent = WAYS[way].promise;
    if (!focus) return;
    error.textContent = "";
    (way === "token" ? token : email).focus();
  };
  show(way, { focus: false });

  return h(
    "div",
    { class: "gate" },
    h(
      "main",
      { class: "gate-in" },
      mark(32),
      h("div", {}, h("h1", { text: "My Hydra saves" }), h("p", { class: "intro", text: "Sign in with your Hydra account" })),
      h(
        "form",
        {
          onsubmit: async (event) => {
            event.preventDefault();
            if (submit.getAttribute("aria-busy")) return;
            error.textContent = "";
            submit.setAttribute("aria-busy", "true");
            try {
              await api.post(
                "/portal/api/login",
                way === "token"
                  ? { accessToken: token.value.trim() }
                  : { email: email.value.trim(), password: password.value },
              );
              await onSuccess();
            } catch (failure) {
              error.textContent = failure.message;
              (way === "token" ? token : password).select();
            } finally {
              submit.removeAttribute("aria-busy");
            }
          },
        },
        byPassword,
        byToken,
        error,
        submit,
        swap,
      ),
      promise,
    ),
  );
}

/**
 * The server knows who this is and says no: the account is blocked, or the
 * portal is off. Signing out is the only way to another account.
 */
export function unavailable({ message, onSignOut }) {
  return h(
    "div",
    { class: "gate" },
    h(
      "main",
      { class: "gate-in" },
      mark(32),
      h("div", {}, h("h1", { text: "Portal unavailable" }), h("p", { class: "intro", text: message })),
      h("div", {}, button("Sign out", { icon: "log-out", onclick: (event) => act(event.currentTarget, onSignOut) })),
    ),
  );
}
