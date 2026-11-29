// Backups and manual sync. One file format for both: a .nitm file (a plain ZIP) holding
//   README.txt   plain-language description of the format (no secrets)
//   header.json  format version + the master key wrapped by the passphrase
//   data.json    all entries/templates/settings, encrypted with the master key
import { CONFIG } from '../config.js';
import { db } from './db.js';
import * as C from './crypto.js';
import * as S from './store.js';
import { makeZip, readZip } from './zip.js';

const dec = new TextDecoder();

export function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iphone';
  if (/iPad/.test(ua)) return 'ipad';
  if (/Android/.test(ua)) return 'android';
  if (/Windows/.test(ua)) return 'windows';
  if (/Mac/.test(ua)) return 'mac';
  return 'device';
}

const README = () => `${CONFIG.appName} backup file
Format version: ${CONFIG.backupFormatVersion}
Created: ${new Date().toISOString()}

This file is a standard ZIP archive (no compression) with three files:

1. README.txt  - this description. Contains no secrets.
2. header.json - how to unlock the data:
     kdf: "PBKDF2-SHA256", iterations, salt (base64)
     wrapped: { iv, ct } (base64) = the 32-byte master key, encrypted with AES-256-GCM
     using the key derived from the passphrase (PBKDF2, 256-bit output).
3. data.json   - { iv, ct } (base64) = AES-256-GCM encryption of a UTF-8 JSON document
     using the master key. 12-byte IV. 128-bit tag appended to ct (Web Crypto default).

To read it without the app:
  a. key  = PBKDF2(passphrase (NFC-normalized UTF-8), salt, iterations, SHA-256, 32 bytes)
  b. master = AES-GCM-decrypt(key, wrapped.iv, wrapped.ct)          -> 32 raw bytes
  c. json = AES-GCM-decrypt(master, data.iv, data.ct)               -> UTF-8 JSON

The decrypted JSON looks like:
{
  "format": ${CONFIG.backupFormatVersion},
  "exportedAt": ISO date, "device": string,
  "entries": [ {
      "id", "type": "journal" | "checklist", "reusable": bool, "title",
      "body": HTML using only p, br, b, i, u, s, mark, a[href], h2 (heading), h3 (subheading),
              ul, ol, li, blockquote (indent). <ul class="checklist"> is a checklist;
              <li data-checked> is a checked item.
      "createdAt", "updatedAt", "deletedAt" (null unless in Trash): ISO dates,
      "pinned", "hiddenFromOnThisDay": bool, "collectionIds": [ids],
      "extras": { "mood", "weather", "location": strings, "cycle": number (cycle day) },
      "schemaVersion": number } ],
  "templates": [ { "id", "name", "type", "body", "createdAt", "updatedAt" } ],
  "collections": [ { "id", "name", "icon", "pinned", "createdAt", "updatedAt" } ],
  "settings": { "moodWords": [strings], "extrasEnabled": { name: bool }, "showWordCount", "autoLocation", "autoWeather": bool },
  "tombstones": { entryId: ISO date it was permanently deleted }
}
Time-of-day labels are not stored; they are calculated from createdAt.
The passphrase is never stored anywhere in this file.
`;

async function buildPayload() {
  return {
    format: CONFIG.backupFormatVersion,
    exportedAt: new Date().toISOString(),
    device: deviceName(),
    entries: [...S.state.entries.values()],
    templates: [...S.state.templates.values()],
    collections: [...S.state.collections.values()],
    settings: S.state.settings,
    tombstones: (await db.meta.get('tombstones')) || {},
  };
}

export async function exportBackup(kind = 'backup') {
  const kr = await db.meta.get('keyring');
  const payload = await buildPayload();
  const box = await C.encryptJSON(S.getMasterKey(), payload);
  const header = { app: CONFIG.appName, format: CONFIG.backupFormatVersion, kdf: 'PBKDF2-SHA256', iterations: kr.iterations, salt: kr.salt, wrapped: kr.wrapped, cipher: 'AES-256-GCM' };
  const blob = makeZip([
    { name: 'README.txt', data: README() },
    { name: 'header.json', data: JSON.stringify(header, null, 2) },
    { name: 'data.json', data: JSON.stringify(box) },
  ]);
  const stamp = new Date().toISOString().slice(0, 10);
  const name = `margins-${stamp}-${deviceName()}${kind === 'sync' ? '-sync' : ''}.${CONFIG.backupExtension}`;
  const file = new File([blob], name, { type: 'application/octet-stream' });
  const now = new Date().toISOString();
  await saveFile(file);
  await db.meta.set('lastBackupAt', now);
  if (kind === 'sync') await db.meta.set('lastSyncAt', now);
  return name;
}

async function saveFile(file) {
  // iPhone: the share sheet offers "Save to Files", OneDrive and Google Drive.
  if (navigator.canShare?.({ files: [file] }) && /iPhone|iPad|Android/.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file], title: file.name }); return; }
    catch (e) { if (e.name === 'AbortError') throw new Error('Backup cancelled'); }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// Opens a backup. If the current key can't read it, asks for the passphrase via askPassphrase().
export async function openBackup(file, askPassphrase, { useCurrentKey = true } = {}) {
  const files = await readZip(file);
  if (!files['header.json'] || !files['data.json']) throw new Error('That file is not a Notes in the Margins backup.');
  const header = JSON.parse(dec.decode(files['header.json']));
  const box = JSON.parse(dec.decode(files['data.json']));
  if (header.format > CONFIG.backupFormatVersion) throw new Error('This backup comes from a newer version of the app. Update the app first.');
  if (useCurrentKey && S.getMasterKey()) {
    try { return { payload: await C.decryptJSON(S.getMasterKey(), box), key: S.getMasterKey(), sameKey: true }; } catch { /* other key */ }
  }
  for (;;) {
    const pass = await askPassphrase();
    if (pass == null) throw new Error('Import cancelled');
    try {
      const kek = await C.passphraseKey(pass, C.b64.to(header.salt), header.iterations);
      const key = await C.unwrapMaster(header.wrapped, kek);
      return { payload: await C.decryptJSON(key, box), key, sameKey: false, passphrase: pass };
    } catch { /* wrong passphrase: ask again */ }
  }
}

// ---------- snapshots (automatic, before every import) ----------
export async function takeSnapshot(reason) {
  const payload = await buildPayload();
  const box = await C.encryptJSON(S.getMasterKey(), payload);
  const snap = { id: 'snap-' + Date.now(), at: new Date().toISOString(), reason, count: payload.entries.length, ...box };
  await db.put('snapshots', snap);
  const all = (await db.all('snapshots')).sort((a, b) => (a.at < b.at ? 1 : -1));
  for (const old of all.slice(CONFIG.importSnapshotsKept)) await db.del('snapshots', old.id);
}
export const listSnapshots = async () => (await db.all('snapshots')).sort((a, b) => (a.at < b.at ? 1 : -1));
export async function rollback(snapId) {
  const snap = await db.get('snapshots', snapId);
  const payload = await C.decryptJSON(S.getMasterKey(), snap);
  await replaceAll(payload);
}

// ---------- applying an import ----------
export async function replaceAll(payload) {
  for (const id of [...S.state.entries.keys()]) { S.state.entries.delete(id); await db.del('records', id); }
  for (const id of [...S.state.templates.keys()]) { S.state.templates.delete(id); await db.del('records', id); }
  for (const id of [...S.state.collections.keys()]) { S.state.collections.delete(id); await db.del('records', id); }
  for (const c of payload.collections || []) await S.saveCollection(c, { touch: false });
  for (const e of payload.entries) await S.saveEntry(e, { touch: false });
  for (const t of payload.templates || []) { S.state.templates.set(t.id, t); await S.saveTemplate(t); }
  if (payload.settings) { S.state.settings = { ...S.state.settings, ...payload.settings }; await S.saveSettings(); }
  await db.meta.set('tombstones', payload.tombstones || {});
}

const same = (a, b) => a.title === b.title && a.body === b.body && JSON.stringify(a.extras || {}) === JSON.stringify(b.extras || {})
  && a.deletedAt === b.deletedAt && a.pinned === b.pinned && a.reusable === b.reusable;

// Returns { apply(choices), conflicts } so the app can ask about conflicts before writing anything.
export async function planMerge(payload) {
  const lastSync = (await db.meta.get('lastSyncAt')) || '1970-01-01T00:00:00Z';
  const localTomb = (await db.meta.get('tombstones')) || {};
  const remoteTomb = payload.tombstones || {};
  const writes = [], removes = [], conflicts = [];
  for (const r of payload.entries) {
    if (localTomb[r.id]) continue;
    const l = S.state.entries.get(r.id);
    if (!l) { writes.push(r); continue; }
    if (same(l, r)) continue;
    const localChanged = l.updatedAt > lastSync;
    const remoteChanged = r.updatedAt > lastSync;
    if (localChanged && remoteChanged) conflicts.push({ local: l, remote: r });
    else if (r.updatedAt > l.updatedAt) writes.push(r);
  }
  for (const [id, at] of Object.entries(remoteTomb)) {
    const l = S.state.entries.get(id);
    if (l && l.updatedAt <= at) removes.push(id);
  }
  return {
    conflicts,
    counts: { added: writes.filter((w) => !S.state.entries.has(w.id)).length, updated: writes.filter((w) => S.state.entries.has(w.id)).length, removed: removes.length },
    async apply(choices = {}) { // choices: { entryId: 'local' | 'remote' }
      for (const w of writes) await S.saveEntry(w, { touch: false });
      for (const c of conflicts) if (choices[c.local.id] === 'remote') await S.saveEntry(c.remote, { touch: false });
      else { c.local.updatedAt = new Date().toISOString(); await S.saveEntry(c.local, { touch: false }); }
      for (const id of removes) await S.destroyEntry(id);
      for (const [id, at] of Object.entries(remoteTomb)) {
        const c = S.state.collections.get(id);
        if (c && c.updatedAt <= at) await S.deleteCollection(id);
      }
      for (const t of payload.templates || []) {
        const lt = S.state.templates.get(t.id);
        if (!lt || t.updatedAt > lt.updatedAt) { S.state.templates.set(t.id, t); await S.saveTemplate(t); }
      }
      for (const c of payload.collections || []) {
        if (localTomb[c.id]) continue;
        const lc = S.state.collections.get(c.id);
        if (!lc || c.updatedAt > lc.updatedAt) await S.saveCollection(c, { touch: false });
      }
      if (payload.settings) {
        const words = new Set([...(S.state.settings.moodWords || []), ...(payload.settings.moodWords || [])]);
        S.state.settings.moodWords = [...words];
        await S.saveSettings();
      }
      await db.meta.set('tombstones', { ...localTomb, ...remoteTomb });
      await db.meta.set('lastSyncAt', new Date().toISOString());
    },
  };
}
