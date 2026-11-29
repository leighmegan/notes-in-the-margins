// In-memory journal state + encrypted persistence. Everything decrypted lives only in memory
// while the app is unlocked.
import { CONFIG } from '../config.js';
import { db } from './db.js';
import * as C from './crypto.js';

let master = null;              // AES-GCM key, only while unlocked
export const state = {
  entries: new Map(),
  templates: new Map(),
  collections: new Map(),   // shown in v2; imported Standard Notes tags land here now
  settings: { id: 'settings', moodWords: [], extrasEnabled: {} },
};
const listeners = new Set();
export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = (what) => listeners.forEach((fn) => fn(what));

export const uid = () => {
  const b = C.randomBytes(12);
  return Date.now().toString(36) + '-' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
};
export const nowISO = () => new Date().toISOString();

// ---------- schema migrations: add a function per version bump ----------
const migrations = {
  // 1: (rec) => rec,   // example: from version 0 to 1
};
function migrate(rec) {
  let v = rec.schemaVersion || 1;
  while (v < CONFIG.schemaVersion) { rec = (migrations[v] || ((r) => r))(rec); v++; rec.schemaVersion = v; }
  return rec;
}

export function newEntry(type = 'journal', fields = {}) {
  const t = nowISO();
  return {
    id: uid(), kind: 'entry', schemaVersion: CONFIG.schemaVersion,
    type, reusable: false, title: '', body: type === 'checklist' ? '<ul class="checklist"><li></li></ul>' : '<p><br></p>',
    createdAt: t, updatedAt: t, pinned: false, hiddenFromOnThisDay: false,
    collectionIds: [], extras: {}, deletedAt: null, ...fields,
  };
}

// ---------- keyring ----------
export const isSetUp = async () => !!(await db.meta.get('keyring'));
export const isUnlocked = () => !!master;
export const getMasterKey = () => master;

export async function createJournal(passphrase) {
  master = await C.newMasterKey();
  await saveKeyring(passphrase);
  await saveSettings();
  emit('unlock');
}

async function saveKeyring(passphrase, keepPasskey = true) {
  const salt = C.randomBytes(16);
  const kek = await C.passphraseKey(passphrase, salt, CONFIG.pbkdf2Iterations);
  const old = (await db.meta.get('keyring')) || {};
  await db.meta.set('keyring', {
    salt: C.b64.from(salt), iterations: CONFIG.pbkdf2Iterations, wrapped: await C.wrapMaster(master, kek),
    passkey: keepPasskey ? old.passkey : undefined,
  });
}

// Used when restoring a backup on a new device: adopt the backup's key so all devices share one key.
export async function adoptMasterKey(key, passphrase) {
  master = key;
  await saveKeyring(passphrase, false);
}

export async function unlockWithPassphrase(passphrase) {
  const kr = await db.meta.get('keyring');
  const kek = await C.passphraseKey(passphrase, C.b64.to(kr.salt), kr.iterations);
  try { master = await C.unwrapMaster(kr.wrapped, kek); } catch { throw new Error('That passphrase does not match.'); }
  await loadAll();
}

export async function verifyPassphrase(passphrase) {
  const kr = await db.meta.get('keyring');
  const kek = await C.passphraseKey(passphrase, C.b64.to(kr.salt), kr.iterations);
  try { await C.unwrapMaster(kr.wrapped, kek); return true; } catch { return false; }
}

// Safari only allows Face ID while the tap that asked for it is still "fresh", so every function
// below calls the Face ID prompt FIRST, before any other awaited work. Callers pass in passkey
// info they loaded ahead of time (passkeyInfo) for the same reason.
export async function passkeyInfo() { return (await db.meta.get('keyring'))?.passkey || null; }

async function storePrf(pkEntry, first) {
  const hkdfSalt = C.randomBytes(16);
  const kek = await C.prfKey(first, hkdfSalt);
  pkEntry.hkdfSalt = C.b64.from(hkdfSalt);
  pkEntry.wrapped = await C.wrapMaster(master, kek);
  pkEntry.canUnlock = true;
  delete pkEntry.needsFinish;
}

export async function enrollPasskey() {
  const pk = await C.createPasskey(CONFIG.appName); // Face ID prompt first
  const entry = { id: pk.id, prfSalt: pk.prfSalt, canUnlock: false };
  if (pk.first) await storePrf(entry, pk.first);
  else if (pk.prfEnabled) entry.needsFinish = true; // one more Face ID tap finishes setup
  const kr = await db.meta.get('keyring');
  kr.passkey = entry;
  await db.meta.set('keyring', kr);
  return entry;
}

// Second step on devices that only hand over the Face ID key on sign-in, not on setup.
export async function finishPasskey(pk) {
  const first = await C.getPasskeyPrf(pk.id, pk.prfSalt); // Face ID prompt first
  if (!first) { pk.needsFinish = false; }
  else await storePrf(pk, first);
  const kr = await db.meta.get('keyring');
  kr.passkey = pk;
  await db.meta.set('keyring', kr);
  return pk;
}

export async function removePasskey() {
  const kr = await db.meta.get('keyring');
  delete kr.passkey;
  await db.meta.set('keyring', kr);
}

// Face ID check only (privacy cover). Returns true when the person verified.
// Returns { ok, error } so the cover can say why Face ID didn't work.
export async function verifyPasskey(pk) {
  if (!pk) return { ok: false, error: 'NoPasskey' };
  try { await C.getPasskeyPrf(pk.id, pk.prfSalt, { prf: false }); return { ok: true }; }
  catch (e) { return { ok: false, error: e?.name || 'Error' }; }
}

export async function unlockWithPasskey(pk) {
  if (!pk?.canUnlock) throw new Error('Face ID can only unlock the app after setup with the passphrase.');
  const first = await C.getPasskeyPrf(pk.id, pk.prfSalt); // Face ID prompt first
  if (!first) throw new Error('This device did not return a Face ID key. Use the passphrase.');
  const kek = await C.prfKey(first, C.b64.to(pk.hkdfSalt));
  master = await C.unwrapMaster(pk.wrapped, kek);
  await loadAll();
}

export async function changePassphrase(oldP, newP) {
  if (!(await verifyPassphrase(oldP))) throw new Error('Current passphrase does not match.');
  await saveKeyring(newP);
}

export function lock() {
  master = null;
  state.entries.clear(); state.templates.clear(); state.collections.clear();
  state.settings = { id: 'settings', moodWords: [], extrasEnabled: {} };
  emit('lock');
}

// ---------- load / save ----------
async function loadAll() {
  const recs = await db.all('records');
  state.entries.clear(); state.templates.clear(); state.collections.clear();
  for (const r of recs) {
    const obj = migrate(await C.decryptJSON(master, r));
    if (r.kind === 'entry') state.entries.set(obj.id, obj);
    else if (r.kind === 'template') state.templates.set(obj.id, obj);
    else if (r.kind === 'collection') state.collections.set(obj.id, obj);
    else if (r.kind === 'settings') { state.settings = { ...state.settings, ...obj }; delete state.settings.cycleStarts; }
  }
  await purgeTrash();
  await pruneAllHistory();
  emit('unlock');
}

async function persist(obj) {
  const box = await C.encryptJSON(master, obj);
  await db.put('records', { id: obj.id, kind: obj.kind, ...box });
}

export async function saveEntry(entry, { touch = true } = {}) {
  if (touch) entry.updatedAt = nowISO();
  state.entries.set(entry.id, entry);
  await persist(entry);
  emit('entries');
}

export async function saveTemplate(t) {
  t.updatedAt = nowISO();
  state.templates.set(t.id, t);
  await persist(t);
  emit('templates');
}

export async function saveCollection(c, { touch = true } = {}) {
  c.kind = 'collection';
  if (touch) c.updatedAt = nowISO();
  state.collections.set(c.id, c);
  await persist(c);
  emit('collections');
}

// Deleting a collection removes it from every entry. Entries themselves stay unless asked.
export async function deleteCollection(id) {
  state.collections.delete(id);
  await db.del('records', id);
  for (const e of state.entries.values()) {
    if (e.collectionIds?.includes(id)) { e.collectionIds = e.collectionIds.filter((c) => c !== id); await saveEntry(e); }
  }
  const tomb = (await db.meta.get('tombstones')) || {};
  tomb[id] = nowISO();
  await db.meta.set('tombstones', tomb);
  emit('collections');
}
export const collectionEntries = (id) => liveEntries().filter((e) => e.collectionIds?.includes(id)).sort(byNewest);
export const sortedCollections = () => [...state.collections.values()].sort((a, b) => a.name.localeCompare(b.name));

export async function deleteTemplate(id) {
  state.templates.delete(id);
  await db.del('records', id);
  emit('templates');
}

export async function saveSettings() {
  state.settings.kind = 'settings';
  state.settings.id = 'settings';
  state.settings.updatedAt = nowISO();
  await persist(state.settings);
  emit('settings');
}

export async function trashEntry(id) {
  const e = state.entries.get(id); if (!e) return;
  e.deletedAt = nowISO(); await saveEntry(e);
}
export async function restoreEntry(id) {
  const e = state.entries.get(id); if (!e) return;
  e.deletedAt = null; await saveEntry(e);
}
export async function destroyEntry(id) {
  state.entries.delete(id);
  await db.del('records', id);
  await db.del('history', id);
  // Tombstone so sync does not bring a destroyed entry back from another device.
  const tomb = (await db.meta.get('tombstones')) || {};
  tomb[id] = nowISO();
  await db.meta.set('tombstones', tomb);
  emit('entries');
}
export async function emptyTrash() {
  for (const e of [...state.entries.values()]) if (e.deletedAt) await destroyEntry(e.id);
}
async function purgeTrash() {
  const cutoff = Date.now() - CONFIG.trashDays * 864e5;
  for (const e of [...state.entries.values()]) if (e.deletedAt && Date.parse(e.deletedAt) < cutoff) await destroyEntry(e.id);
}

// ---------- 24-hour undo history ----------
export async function loadHistory(entryId) {
  const rec = await db.get('history', entryId);
  if (!rec) return { steps: [], index: -1 };
  const h = await C.decryptJSON(master, rec);
  return pruneHistory(h);
}
export async function saveHistory(entryId, h) {
  const box = await C.encryptJSON(master, pruneHistory(h));
  await db.put('history', { id: entryId, ...box });
}
function pruneHistory(h) {
  const cutoff = Date.now() - CONFIG.undoWindowHours * 36e5;
  let drop = 0;
  // Keep the newest step before the cutoff as the floor you can undo back to.
  while (drop < h.steps.length - 1 && h.steps[drop + 1].t < cutoff) drop++;
  if (h.steps.length > CONFIG.undoMaxSteps) drop = Math.max(drop, h.steps.length - CONFIG.undoMaxSteps);
  if (drop) { h.steps = h.steps.slice(drop); h.index = Math.max(0, h.index - drop); }
  return h;
}
async function pruneAllHistory() {
  const recs = await db.all('history');
  for (const r of recs) {
    if (!state.entries.has(r.id)) { await db.del('history', r.id); continue; }
  }
}

// ---------- helpers ----------
export const liveEntries = () => [...state.entries.values()].filter((e) => !e.deletedAt);
export const trashedEntries = () => [...state.entries.values()].filter((e) => e.deletedAt);
export const byNewest = (a, b) => (a.createdAt < b.createdAt ? 1 : -1);

export function timeLabel(iso) {
  const d = new Date(iso);
  const mins = d.getHours() * 60 + d.getMinutes();
  const list = CONFIG.timeLabels
    .map((t) => ({ ...t, m: +t.start.slice(0, 2) * 60 + +t.start.slice(3) }))
    .sort((a, b) => a.m - b.m);
  let pick = list[list.length - 1];
  for (const t of list) if (mins >= t.m) pick = t;
  return pick.label;
}
