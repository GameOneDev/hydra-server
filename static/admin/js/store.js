/**
 * The overview numbers, kept for a few seconds.
 *
 * The sidebar counts and the Overview screen need the same answer at the same
 * moment; this lets them share one request.
 */

import { api } from "/assets/shared/js/api.js";

const FRESH_FOR = 5000;

let pending = null;
let askedAt = 0;

export function overview() {
  if (!pending || Date.now() - askedAt > FRESH_FOR) {
    askedAt = Date.now();
    pending = api.get("/admin/api/overview");
    pending.catch(invalidate);
  }
  return pending;
}

/** Something changed: the next ask goes to the server. */
export function invalidate() {
  pending = null;
}
