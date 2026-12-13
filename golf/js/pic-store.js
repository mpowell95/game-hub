// golf/js/pic-store.js - Golf's course pictures, kept on the phone between visits (2026-12-10, Matt:
// "make both faster", after his recording showed the course map on a green "Loading" screen for about
// 2 s and the setup screen's hole pictures blank for about 1 s each time).
//
// Both pictures are DRAWN from the course data: the whole-course overview (`render.js` `buildOverview`,
// seconds on a phone) and each hole's thumbnail (it needs the course's files loaded first). Drawn once,
// they are saved here (IndexedDB `gamehub-golf-pics`), keyed by the course's version (`card.v`), so the
// next visit shows them at once. A new course build has a new version: its old pictures are dropped.
//
// A picture is not player data: nothing here is ever sent anywhere, and losing it only means drawing it
// again. Every call fails quietly to "not saved" (a private window, storage full, no IndexedDB).

const DB = 'gamehub-golf-pics';
const STORE = 'pics';
let dbP = null;

function open() {
  if (dbP) return dbP;
  dbP = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      const rq = indexedDB.open(DB, 1);
      rq.onupgradeneeded = () => { rq.result.createObjectStore(STORE); };
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => resolve(null);
      rq.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return dbP;
}

/** The key prefix of one course version, e.g. `bayclub@c28125e87e07|`. Null when the course has no
 *  version (a course bundled with the game: its pictures are quick to draw and are not saved). */
// The DRAWING's own version (2026-12-12): raise it when the game draws a course differently with the course files
// unchanged (tee boxes on top, world.js), so a phone's saved pictures are drawn again. Older pictures are pruned.
export const PIC_DRAW = 2;
export function picPrefix(course) {
  return course && course.v ? `${course.id}@${course.v}|d${PIC_DRAW}|` : null;
}

/** Every saved picture of one course version, as ImageBitmaps: Map(key without prefix -> bitmap). */
export async function loadPics(prefix) {
  const out = new Map();
  if (!prefix || typeof createImageBitmap !== 'function') return out;
  const db = await open();
  if (!db) return out;
  const rows = await new Promise((resolve) => {
    try {
      const rows = [];
      const tx = db.transaction(STORE, 'readonly');
      const cur = tx.objectStore(STORE).openCursor(IDBKeyRange.bound(prefix, prefix + '￿'));
      cur.onsuccess = () => { const c = cur.result; if (!c) { resolve(rows); return; } rows.push([c.key, c.value]); c.continue(); };
      cur.onerror = () => resolve(rows);
    } catch { resolve([]); }
  });
  await Promise.all(rows.map(async ([k, blob]) => {
    try { out.set(k.slice(prefix.length), await createImageBitmap(asBlob(blob))); } catch { /* a bad picture: drawn again */ }
  }));
  return out;
}

const asBlob = (v) => (v instanceof Blob ? v : new Blob([v], { type: 'image/png' }));

/** One saved picture, or null. */
export async function loadPic(prefix, key) {
  if (!prefix || typeof createImageBitmap !== 'function') return null;
  const db = await open();
  if (!db) return null;
  const blob = await new Promise((resolve) => {
    try {
      const rq = db.transaction(STORE, 'readonly').objectStore(STORE).get(prefix + key);
      rq.onsuccess = () => resolve(rq.result || null);
      rq.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  if (!blob) return null;
  try { return await createImageBitmap(asBlob(blob)); } catch { return null; }
}

/** A canvas (or OffscreenCanvas: the map builder's) as PNG bytes. */
function pngOf(canvas) {
  if (typeof canvas.convertToBlob === 'function') return canvas.convertToBlob({ type: 'image/png' });
  if (typeof canvas.toBlob === 'function') return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return Promise.resolve(null);
}

/** Save a canvas as a picture (after the frame it was drawn in; never blocks the screen). Also drops this
 *  course's pictures from any OTHER version, once per course per page. Stored as bytes, not a Blob:
 *  Safari refuses some Blobs in IndexedDB ("Error preparing Blob/File data"). */
const pruned = new Set();
export function savePic(prefix, key, canvas) {
  if (!prefix || !canvas) return;
  setTimeout(async () => {
    try {
      const blob = await pngOf(canvas);
      if (!blob) return;
      const buf = await blob.arrayBuffer();
      const db = await open();
      if (!db) return;
      const tx = db.transaction(STORE, 'readwrite');
      const st = tx.objectStore(STORE);
      st.put(buf, prefix + key);
      const course = prefix.slice(0, prefix.indexOf('@') + 1);
      if (!pruned.has(course)) {
        pruned.add(course);
        const cur = st.openCursor(IDBKeyRange.bound(course, course + '\uffff'));
        cur.onsuccess = () => { const c = cur.result; if (!c) return; if (!String(c.key).startsWith(prefix)) c.delete(); c.continue(); };
      }
      tx.onerror = () => console.warn('[golf] a course picture was not saved', tx.error);
    } catch (e) { console.warn('[golf] a course picture was not saved', e); }
  }, 0);
}
