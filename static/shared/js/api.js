/**
 * The one place that talks to the server.
 *
 * Every call funnels through `request`, so a 401 anywhere in the panel ends
 * up as a single "signed out" event rather than each view inventing its own
 * recovery.
 */

export class ApiError extends Error {
  constructor(message, status) {
    /* The API writes "wrong password"; on screen it is a sentence. */
    super(message.charAt(0).toUpperCase() + message.slice(1));
    this.name = "ApiError";
    this.status = status;
  }
}

/** Fired on any 401; main.js swaps in the sign-in screen. */
export const events = new EventTarget();

function url(path, query) {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, value);
  }
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

async function request(path, { method = "GET", body, raw, query, signal } = {}) {
  let response;
  try {
    response = await fetch(url(path, query), {
      method,
      signal,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ApiError("Can’t reach the server", 0);
  }

  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    if (response.status === 401) events.dispatchEvent(new CustomEvent("unauthorized"));
    throw new ApiError(detail.message || response.statusText || "Something went wrong", response.status);
  }

  if (response.status === 204) return null;
  return response.json().catch((error) => {
    if (error.name === "AbortError") throw error;
    /* A proxy's own page, or an answer that was cut short. */
    throw new ApiError("The server sent an answer this page can’t read", response.status);
  });
}

export const api = {
  get: (path, query, options) => request(path, { ...options, query }),
  post: (path, body) => request(path, { method: "POST", body }),
  put: (path, body) => request(path, { method: "PUT", body }),
  del: (path) => request(path, { method: "DELETE" }),
};

/**
 * One page of a list. The last row of the last page may be gone since, deleted
 * or no longer matching: then it is the page before.
 */
export async function getPage(path, query, options) {
  const page = await api.get(path, query, options);
  const past = !page.rows.length && page.total && Number(query.page) > page.pageCount;
  return past ? getPage(path, { ...query, page: page.pageCount }, options) : page;
}

/**
 * Sends a file as the whole request body.
 *
 * Not multipart: the endpoints that take a file take exactly one, and the
 * bytes arriving unwrapped means a 2 GB database doesn't have to be
 * base64'd or re-assembled on the far side.
 */
export function upload(path, file) {
  return request(path, { method: "POST", raw: file });
}

/**
 * Opens a signed download in a new tab. Downloads are redirects to a
 * short-lived storage URL, so they can't be prefetched or embedded — the
 * click has to happen when the operator asks for the file.
 */
export function download(path) {
  window.open(path, "_blank", "noopener");
}
