// Google Keep import. Reads the zip from Google Takeout (takeout.google.com → Keep only).
// Each note is a .json file inside Takeout/Keep/. Fields used:
//   title, textContent, listContent [{ text, isChecked }], labels [{ name }],
//   isPinned, isArchived, isTrashed, createdTimestampUsec, userEditedTimestampUsec (microseconds)
// Text notes become entries; list notes become checklists. Labels become collections.
// Trashed notes are skipped. Photos, drawings and recordings are skipped (noted in the summary).
// Re-importing the same file skips notes already imported.
import { CONFIG } from '../config.js';
import * as S from './store.js';
import { readZip } from './zip.js';
import { sanitize } from './sanitize.js';
import { esc } from './ui.js';
import { fromLines } from './snimport.js';

const usecToISO = (u) => (u ? new Date(Math.floor(Number(u) / 1000)).toISOString() : null);

export async function readKeep(file) {
  const files = await readZip(file);
  const dec = new TextDecoder();
  const notes = [];
  for (const [name, bytes] of Object.entries(files)) {
    if (!/\.json$/i.test(name) || !/(^|\/)Keep\//.test(name)) continue;
    try {
      const n = JSON.parse(dec.decode(bytes));
      if (n && ('textContent' in n || 'listContent' in n || 'title' in n)) notes.push({ n, key: name.replace(/^.*Keep\//, '') });
    } catch { /* not a note file */ }
  }
  if (!notes.length) throw new Error('No Google Keep notes found. Use the zip from Google Takeout with Keep selected.');
  return plan(notes);
}

function plan(notes) {
  const already = new Set([...S.state.entries.values()].map((e) => e.sourceId).filter(Boolean));
  const byName = new Map([...S.state.collections.values()].map((c) => [c.name.toLowerCase(), c]));
  const collections = [];
  const collectionFor = (name) => {
    const k = name.trim().toLowerCase();
    if (!k) return null;
    if (!byName.has(k)) {
      const c = { id: S.uid(), kind: 'collection', name: name.trim(), icon: null, pinned: false, sourceId: 'keep-label:' + k,
        createdAt: S.nowISO(), updatedAt: S.nowISO(), schemaVersion: CONFIG.schemaVersion };
      byName.set(k, c); collections.push(c);
    }
    return byName.get(k).id;
  };

  const entries = [];
  let trashed = 0, skippedAlready = 0, withMedia = 0, empty = 0;
  for (const { n, key } of notes) {
    if (n.isTrashed) { trashed++; continue; }
    const created = usecToISO(n.createdTimestampUsec) || usecToISO(n.userEditedTimestampUsec) || S.nowISO();
    const sourceId = `keep:${key}:${n.createdTimestampUsec || ''}`;
    if (already.has(sourceId)) { skippedAlready++; continue; }
    if (n.attachments?.length) withMedia++;

    let html, type;
    if (Array.isArray(n.listContent) && n.listContent.length) {
      const lines = n.listContent.map((i) => `- [${i.isChecked ? 'x' : ' '}] ${(i.text || '').replace(/\n/g, ' ')}`);
      const extra = (n.textContent || '').trim() ? (n.textContent || '').split(/\r?\n/) : [];
      ({ html } = fromLines([...extra, ...lines]));
      type = extra.length ? 'journal' : 'checklist';
    } else {
      ({ html, type } = fromLines((n.textContent || '').split(/\r?\n/)));
    }
    // Keep links (annotations) are added at the end so nothing is lost.
    for (const a of n.annotations || []) {
      if (a.url) html += `<p><a href="${esc(a.url)}">${esc(a.title || a.url)}</a></p>`;
    }
    let title = (n.title || '').trim();
    if (!title) {
      const first = ((n.textContent || '').split(/\r?\n/).find((l) => l.trim()) || n.listContent?.[0]?.text || '').trim();
      title = first.length > 60 ? first.slice(0, 57) + '…' : first;
    }
    if (!title && html === '<p><br></p>') { empty++; continue; }

    entries.push(S.newEntry(type, {
      title,
      body: sanitize(html),
      createdAt: created,
      updatedAt: usecToISO(n.userEditedTimestampUsec) || created,
      pinned: !!n.isPinned,
      collectionIds: (n.labels || []).map((l) => collectionFor(l.name || '')).filter(Boolean),
      sourceId,
    }));
  }
  return {
    entries, collections,
    summary: { notes: entries.length, labels: collections.length, trashed, skippedAlready, withMedia, empty },
    async apply() {
      for (const c of collections) await S.saveCollection(c, { touch: false });
      for (const e of entries) await S.saveEntry(e, { touch: false });
    },
  };
}
