// golf-aces.js - the Hole in One badge on a person's leaderboard page and on Me (Matt, 2026-12-22: "He should have an
// accolade or something for that", then "yeah that works" to the mockup). PURE: reads one person's aggregated golf
// record (players-agg.js), stores nothing.
//
// Which holes: every `gf.bestHole` of 1 (the Tutorial left out). How many: `gf.aces` (finished rounds), never fewer than
// the holes. When: `gf.aceAt` (kept from 2026-12-22), or ACE_DATES for one the play log proves; no date = none shown.
const COURSE_NAMES = { pinevalley: 'Pine Valley', freshpond: 'Fresh Pond', bayclub: 'Bay Club', worcester: 'Worcester CC',
  heritage: 'Heritage CC', redmesa: 'Red Mesa', coralkeys: 'Coral Keys', oasissands: 'Oasis Sands' };
/** Holes in one from before the date was kept, by player code (the play log's own entry). */
const ACE_DATES = { '3VN33': { 'pinevalley:2': Date.UTC(2026, 10, 4, 14, 52) } };

/** { n, courses: [{ name, holes: [n] }], at } or null. `at` (ms) only when there is one hole and its day is known.
 *  `skip` = course ids not shown to this viewer (a course still admin only). */
export function golfAces(golf, code, skip = []) {
  const gf = (golf && golf.gf) || {};
  const by = new Map(), keys = [];
  let hid = false;
  for (const [k, v] of Object.entries(gf.bestHole || {})) {
    const [c, h] = k.split(':');
    if (v !== 1 || c === 'tutorial' || !(+h > 0)) continue;
    if (skip.includes(c)) { hid = true; continue; }
    keys.push(k);
    if (!by.has(c)) by.set(c, []);
    by.get(c).push(+h);
  }
  if (!keys.length) return null;
  const n = Math.max(hid ? 0 : gf.aces | 0, keys.length);
  const dates = { ...(ACE_DATES[String(code || '').trim().toUpperCase()] || {}), ...(gf.aceAt || {}) };
  return { n, at: keys.length === 1 && n === 1 ? dates[keys[0]] || null : null,
    courses: [...by].map(([c, holes]) => ({ name: COURSE_NAMES[c] || c.toUpperCase(), holes: holes.sort((a, b) => a - b) })) };
}
export default { golfAces };
