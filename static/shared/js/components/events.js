/** How a recorded event looks, wherever it is listed. */

import { h, icon } from "/assets/shared/js/dom.js";
import * as fmt from "/assets/shared/js/format.js";

/* The first prefix that fits, so a kind added on the server later still gets
   the picture of its family. */
const ICONS = [
  ["cloud_save.restored", "undo-2"],
  ["cloud_save.deleted", "trash-2"],
  ["cloud_save.", "cloud"],
  ["backup.deleted", "trash-2"],
  ["backup.", "upload"],
  ["emulation_save.deleted", "trash-2"],
  ["emulation_save.", "memory-stick"],
  ["souvenir.reported", "flag"],
  ["souvenir.deleted", "trash-2"],
  ["souvenir.", "trophy"],
  ["hd_screenshot.deleted", "trash-2"],
  ["hd_screenshot.", "image"],
  ["hidden_games.", "eye-off"],
  ["storage.", "hard-drive"],
  ["user.online", "wifi"],
  ["user.", "user"],
  ["auth.", "log-in"],
  ["admin.save.", "save"],
  ["admin.backup.", "database"],
  ["admin.user.", "users"],
  ["admin.report.", "flag"],
  ["admin.souvenir.", "flag"],
  ["admin.webhook.", "webhook"],
  ["admin.schedule.", "calendar-clock"],
  ["admin.task.", "calendar-clock"],
  ["admin.settings.", "sliders-horizontal"],
  ["admin.", "wrench"],
  ["system.started", "power"],
  ["system.backup", "database"],
  ["system.task.", "calendar-clock"],
  ["system.webhook", "webhook"],
  ["system.", "server"],
];

/** What each family of events is called, and what is in it. Webhooks and the
 *  triggers of tasks store the prefix, so a kind added to a family later is
 *  covered too. */
export const FAMILIES = {
  "cloud_save.": ["Cloud saves", "Uploads, restores and conflicts"],
  "backup.": ["Save backups", "Uploads and deletions"],
  "emulation_save.": ["Emulation saves", "Uploads and deletions"],
  "souvenir.": ["Souvenirs", "New, deleted and reported ones"],
  "hd_screenshot.": ["HD screenshots", "Uploads and refused uploads"],
  "hidden_games.": ["Hidden games", "Games players hide or show"],
  "storage.": ["Storage", "Full quotas and damaged uploads"],
  "user.": ["Users", "First sync and coming online"],
  "auth.": ["Sign-ins", "This panel and the portal"],
  "admin.": ["Admin actions", "Anything done in this panel"],
  "system.": ["Server", "Starts, tasks and their failures"],
};

const BY_CATEGORY = { sync: "save", admin: "wrench", auth: "log-in", system: "server" };

/** The event's picture. A warning's own mark replaces it. */
export function eventIcon(event) {
  if (event.severity === "critical") return icon("circle-alert");
  if (event.severity === "warning") return icon("triangle-alert");
  const match = ICONS.find(([prefix]) => event.kind.startsWith(prefix));
  return icon(match?.[1] ?? BY_CATEGORY[event.category] ?? "circle");
}

/**
 * The event's text, without the marks the server joins a label on with:
 * "Uploaded a save backup — NG+2" reads "Uploaded a save backup, NG+2".
 */
export function eventText(event) {
  return event.summary.replaceAll(/ [—·] /g, ", ");
}

/** Who acts without being a user. */
export const ACTORS = { admin: "Admin", system: "Server", anonymous: "Not signed in" };

/**
 * Who did it, and who it was done to if that is someone else: an operator who
 * blocks a user, a player who reports another one's picture. The server keeps
 * the id of whoever acted, and a name only for the user it is about.
 */
function parties(event) {
  const id = /^user:(.+)$/.exec(event.actor ?? "")?.[1];
  const about = event.user?.id ? event.user : null;
  if (about && (id ? id === about.id : !ACTORS[event.actor])) return { actor: person(about) };
  return {
    actor: id
      ? h("a", { class: "cut who-name link", href: `#${fmt.userPath({ id })}`, title: id, text: "A player" })
      : h("span", { class: "cut who-name", text: ACTORS[event.actor] ?? event.actor ?? "Server" }),
    about,
  };
}

const person = (user) => h("a", { class: "cut who-name link", href: `#${fmt.userPath(user)}`, text: fmt.userName(user) });

/** What happened, and to whom, unless the summary names them already. */
function what(event, about) {
  const text = eventText(event);
  const name = about ? fmt.userName(about) : "";
  return name && !text.includes(name) ? `${text}: ${name}` : text;
}

/**
 * `withActor: false` leaves the name out: on a user's own screen. `gameHref`
 * says where a game's name leads, null for nowhere.
 */
export function eventFeed(events, { withActor = true, gameHref = (game) => `#${fmt.gamePath(game)}` } = {}) {
  const today = new Date().toDateString();
  return h(
    "ul",
    { class: `feed${withActor ? "" : " own"}` },
    ...events.map((event) => {
      const { actor, about } = withActor ? parties(event) : {};
      const text = what(event, about);
      return h(
        "li",
        { class: event.severity === "info" ? null : `is-${event.severity}` },
        h("time", {
          class: "when",
          datetime: event.at,
          title: fmt.dateTime(event.at),
          text: new Date(event.at).toDateString() === today ? fmt.clock(event.at) : fmt.day(event.at),
        }),
        eventIcon(event),
        actor,
        h("span", { class: `what cut${event.game?.objectId ? "" : " alone"}`, title: text, text }),
        event.game?.objectId ? gameName(event.game, gameHref(event.game)) : null,
        h("span", { class: "size", text: event.sizeBytes ? fmt.bytes(event.sizeBytes) : "" }),
      );
    }),
  );
}

function gameName(game, href) {
  const text = fmt.gameName(game);
  return href
    ? h("a", { class: "of cut link", href, title: text, text })
    : h("span", { class: "of cut", title: text, text });
}
