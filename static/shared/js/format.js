/** Value formatting, shared so the same number never reads two ways. */

const UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];

/** Binary sizes, the unit everything on disk is measured in. */
export function bytes(value) {
  const n = Number(value) || 0;
  if (n <= 0) return "0 B";
  let exponent = Math.min(UNITS.length - 1, Math.floor(Math.log2(n) / 10));
  /* 1015 KB takes more room than 0.99 MB and says less. */
  if (n / 1024 ** exponent >= 1000 && exponent < UNITS.length - 1) exponent += 1;
  const scaled = n / 1024 ** exponent;
  const digits = exponent === 0 ? 0 : scaled < 10 ? 2 : scaled < 100 ? 1 : 0;
  return `${scaled.toFixed(digits)} ${UNITS[exponent]}`;
}

/* The interface is in English, so its numbers and dates are too. The
   reader's own locale would mix two languages in one line. */
const NUMBER = new Intl.NumberFormat("en");
const COMPACT = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

export function number(value) {
  return NUMBER.format(Number(value) || 0);
}

/** Compact form for axis ticks and dense tiles: 12.4k, 3.1M. */
export function compact(value) {
  return COMPACT.format(Number(value) || 0);
}

export function percent(ratio, digits = 0) {
  return `${((Number(ratio) || 0) * 100).toFixed(digits)}%`;
}

const PLATFORMS = { win32: "Windows", windows: "Windows", linux: "Linux", darwin: "macOS", macos: "macOS" };

/** What a launcher calls its system, as the system calls itself. */
export function platform(value) {
  return PLATFORMS[String(value ?? "").toLowerCase()] ?? value ?? "";
}

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const WEEKDAYS = "Sun Mon Tue Wed Thu Fri Sat".split(" ");

const two = (value) => String(value).padStart(2, "0");

function parse(value) {
  if (!value) return null;
  /* A bare calendar day ("2026-12-21") is that day everywhere. Handed to
     Date() it means midnight UTC, which is the evening before in half the
     world. */
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const parsed = day ? new Date(+day[1], +day[2] - 1, +day[3]) : new Date(value);
  return Number.isNaN(+parsed) ? null : parsed;
}

/** "21 Dec", with the year once it isn't this one. */
export function day(value) {
  const at = parse(value);
  if (!at) return "";
  const year = at.getFullYear() === new Date().getFullYear() ? "" : ` ${at.getFullYear()}`;
  return `${at.getDate()} ${MONTHS[at.getMonth()]}${year}`;
}

/** "Mon 21 Dec" */
export function weekday(value) {
  const at = parse(value);
  return at ? `${WEEKDAYS[at.getDay()]} ${day(value)}` : "";
}

/** "21 Dec 2026" */
export function date(value) {
  const at = parse(value);
  return at ? `${at.getDate()} ${MONTHS[at.getMonth()]} ${at.getFullYear()}` : "never";
}

/** "22:31", in the reader's own time zone. */
export function clock(value) {
  const at = parse(value);
  return at ? `${two(at.getHours())}:${two(at.getMinutes())}` : "";
}

/** "21 Dec 2026, 22:31" */
export function dateTime(value) {
  return parse(value) ? `${date(value)}, ${clock(value)}` : "never";
}

export const monthName = (at) => MONTHS[at.getMonth()];

/* Each limit is where the next unit would round to a full one, so there is no
   "60 minutes ago" or "24 hours ago". */
const RELATIVE_STEPS = [
  [59.5 * 60, "minute", 60],
  [23.5 * 3600, "hour", 3600],
  [1209600, "day", 86400],
  [3024000, "week", 604800],
  [31557600, "month", 2629800],
  [Infinity, "year", 31557600],
];

const RELATIVE = new Intl.RelativeTimeFormat("en");

/** "3 minutes ago", "in 2 days": the form an operator scans fastest. */
export function relative(value) {
  const at = parse(value);
  if (!at) return "never";

  const seconds = (at - Date.now()) / 1000;
  const magnitude = Math.abs(seconds);
  if (magnitude < 45) return "just now";

  const [, unit, divisor] = RELATIVE_STEPS.find(([limit]) => magnitude < limit);
  return RELATIVE.format(Math.round(seconds / divisor), unit);
}

/** Playtime and uptime: days and hours, never 4913 minutes. */
export function duration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);

  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m`;
  return `${total}s`;
}

export function plural(count, singular, pluralForm = `${singular}s`) {
  return `${number(count)} ${Math.abs(Number(count)) === 1 ? singular : pluralForm}`;
}

export function quota(value) {
  return Number(value) > 0 ? bytes(value) : "no limit";
}

/**
 * A JSON key as a human label: "safetyBackup" -> "Safety backup".
 *
 * Sentence case, not title case — but only where a capital follows a lowercase
 * letter, so an acronym someone wrote deliberately ("clientIP") survives.
 */
export function label(key) {
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, (_, before, capital) => `${before} ${capital.toLowerCase()}`)
    .replace(/^./, (char) => char.toUpperCase())
    .trim();
}

/** Enough of a SHA-256 to recognise, not so much it wraps. */
export function shortHash(hash = "") {
  return hash.slice(0, 10);
}

/** Whether the store ever answered with a name for this game. */
export function isGameNamed(game) {
  return Boolean(game?.name?.trim());
}

/** Game display name, falling back to the raw id the launcher sent. */
export function gameName(game) {
  if (!game) return "Unknown game";
  return (isGameNamed(game) && game.name.trim()) || game.objectId || "Unknown game";
}

/** What to call a save in a sentence. A memory card belongs to no single game. */
export function saveName(row) {
  return row.game?.objectId ? gameName(row.game) : row.label || "an emulation save";
}

/** A name inside a sentence: "HD screenshots" stays, "Cloud saves" doesn't. */
export function inSentence(name) {
  return /^[A-Z][a-z]/.test(name) ? name.charAt(0).toLowerCase() + name.slice(1) : name;
}

export function gameSub(game) {
  if (!game?.shop) return "";
  return `${game.shop}/${game.objectId}`;
}

export function gamePath(game) {
  return `/games/${encodeURIComponent(game.shop)}/${encodeURIComponent(game.objectId)}`;
}

export function userPath(user) {
  return `/users/${encodeURIComponent(user.id)}`;
}

export function userName(user) {
  return user?.displayName || user?.username || user?.id || "Unknown user";
}

/* The launcher's words for the pictures a game can have in its library. */
const STEAM_APP = /^https:\/\/[^/]+\.steamstatic\.com\/(?:store_item_assets\/)?steam\/apps\/\d+(?=\/)/;

/**
 * Another picture of the same game on Steam, or null for other stores. The
 * server stores the smallest one, a "capsule" 231px wide.
 */
export function steamPicture(url, name) {
  const app = STEAM_APP.exec(url ?? "")?.[0];
  return app ? `${app}/${name}.jpg` : null;
}

const IMAGES = { grids: "Cover", heroes: "Banner", logos: "Logo", icons: "Icon" };
export const imageKind = (kind) => IMAGES[kind] ?? label(kind);

/** "covers, logos and icons", or "or" between the last two. */
export const list = (words, type = "conjunction") => new Intl.ListFormat("en-GB", { type }).format(words);
