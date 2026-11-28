// Standard Notes import. Reads the decrypted backup (the .zip Standard Notes downloads, or the
// "Standard Notes Backup and Import File.txt" inside it) and turns notes into entries.
//   - Plain text and Markdown notes: lines become paragraphs; "- " / "* " lines become bullets,
//     "- [ ]" / "- [x]" become checklist items, "1. " numbered lists; 4 spaces or a tab = one indent.
//   - Super (rich text) notes: text is pulled out of Super's saved structure, keeping lists.
//   - Tags become collections. Pinned or starred notes are pinned.
//   - Conflict copies go to Trash, so they're recoverable for 30 days.
//   - Trashed and deleted notes are skipped. Re-importing the same file skips notes already imported.
import { CONFIG } from '../config.js';
import * as S from './store.js';
import { readZip } from './zip.js';
import { sanitize } from './sanitize.js';
import { esc } from './ui.js';

const BACKUP_NAME = 'Standard Notes Backup and Import File.txt';

export async function readStandardNotes(file) {
  let text;
  if (/\.zip$/i.test(file.name) || file.type.includes('zip')) {
    const files = await readZip(file);
    const key = Object.keys(files).find((k) => k.endsWith(BACKUP_NAME)) || Object.keys(files).find((k) => /Backup.*\.txt$/i.test(k));
    if (!key) throw new Error('That zip doesn’t contain a Standard Notes backup file.');
    text = new TextDecoder().decode(files[key]);
  } else text = await file.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('That file isn’t a Standard Notes backup.'); }
  if (!Array.isArray(data.items)) throw new Error('That file isn’t a Standard Notes backup.');
  if (data.items.some((i) => typeof i.content === 'string' && i.content.startsWith('00'))) {
    throw new Error('This backup is encrypted. In Standard Notes, download a Decrypted backup instead.');
  }
  return plan(data.items);
}

function plan(items) {
  const already = new Set([...S.state.entries.values()].map((e) => e.sourceId).filter(Boolean));
  const existingCollections = new Map([...S.state.collections.values()].map((c) => [c.sourceId || c.name.toLowerCase(), c]));
  const notes = items.filter((i) => i.content_type === 'Note' && !i.deleted && i.content);
  const tags = items.filter((i) => i.content_type === 'Tag' && !i.deleted && i.content);

  const collections = [];
  const noteToCollections = new Map();
  for (const t of tags) {
    const name = (t.content.title || '').trim();
    if (!name) continue;
    let c = existingCollections.get('sn:' + t.uuid) || existingCollections.get(name.toLowerCase());
    if (!c) {
      c = { id: S.uid(), kind: 'collection', name, icon: null, pinned: false, sourceId: 'sn:' + t.uuid,
        createdAt: t.created_at || S.nowISO(), updatedAt: S.nowISO(), schemaVersion: CONFIG.schemaVersion };
      collections.push(c);
    }
    for (const r of t.content.references || []) {
      if (r.content_type !== 'Note') continue;
      if (!noteToCollections.has(r.uuid)) noteToCollections.set(r.uuid, []);
      noteToCollections.get(r.uuid).push(c.id);
    }
  }

  const entries = [];
  let skippedTrashed = 0, skippedAlready = 0, conflicts = 0;
  for (const n of notes) {
    const c = n.content;
    if (c.trashed) { skippedTrashed++; continue; }
    if (already.has('sn:' + n.uuid)) { skippedAlready++; continue; }
    const { html, type } = convert(c);
    const isConflict = !!c.conflict_of;
    if (isConflict) conflicts++;
    const sn = c.appData?.['org.standardnotes.sn'] || {};
    entries.push(S.newEntry(type, {
      title: (c.title || '').trim() + (isConflict ? ' (conflict copy)' : ''),
      body: sanitize(html),
      createdAt: n.created_at || S.nowISO(),
      updatedAt: n.updated_at || n.created_at || S.nowISO(),
      pinned: !!(sn.pinned || c.starred),
      collectionIds: noteToCollections.get(n.uuid) || [],
      deletedAt: isConflict ? S.nowISO() : null,
      sourceId: 'sn:' + n.uuid,
    }));
  }
  return {
    entries, collections,
    summary: { notes: entries.length - conflicts, conflicts, tags: collections.length, skippedTrashed, skippedAlready },
    async apply() {
      for (const col of collections) await S.saveCollection(col, { touch: false });
      for (const e of entries) await S.saveEntry(e, { touch: false });
    },
  };
}

// ---------- conversion ----------
function convert(c) {
  const text = c.text || '';
  if (c.noteType === 'super' || /^\s*\{\s*"root"/.test(text)) {
    try { return fromLines(superToLines(JSON.parse(text))); } catch { /* fall back to plain text */ }
  }
  return fromLines(text.split(/\r?\n/));
}

// Super notes are saved as a tree of nodes; flatten it to plain-text-style lines.
function superToLines(doc) {
  const lines = [];
  const inline = (node) => (node.children || []).map((ch) => (ch.type === 'text' ? ch.text : ch.type === 'linebreak' ? ' ' : inline(ch))).join('');
  const walk = (node, depth) => {
    for (const ch of node.children || []) {
      if (ch.type === 'list') {
        for (const li of ch.children || []) {
          const nested = (li.children || []).filter((x) => x.type === 'list');
          const own = inline({ children: (li.children || []).filter((x) => x.type !== 'list') });
          const pad = '    '.repeat(depth);
          if (own.trim()) {
            if (ch.listType === 'check') lines.push(`${pad}- [${li.checked ? 'x' : ' '}] ${own}`);
            else if (ch.listType === 'number') lines.push(`${pad}1. ${own}`);
            else lines.push(`${pad}- ${own}`);
          }
          for (const sub of nested) walk({ children: [sub] }, depth + 1);
        }
      } else if (ch.type === 'heading') lines.push(`${ch.tag === 'h1' || ch.tag === 'h2' ? '#' : '##'} ${inline(ch)}`);
      else lines.push(inline(ch));
    }
  };
  walk(doc.root || doc, 0);
  return lines;
}

const RE = {
  check: /^[-*+]\s+\[([ xX])\]\s?(.*)$/,
  bullet: /^[-*+•]\s+(.*)$/,
  number: /^\d+[.)]\s+(.*)$/,
  heading: /^(#{1,6})\s+(.*)$/,
};

function inlineMd(s) {
  let h = esc(s);
  h = h.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>');
  h = h.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
  return h;
}

function fromLines(lines) {
  const out = [];
  let stack = []; // open lists: { kind, depth }
  let items = 0, checks = 0;
  const closeTo = (depth) => {
    while (stack.length && stack[stack.length - 1].depth >= depth) out.push(stack.pop().kind === 'number' ? '</li></ol>' : '</li></ul>');
  };
  const tagFor = (k) => (k === 'number' ? '<ol>' : k === 'check' ? '<ul class="checklist">' : '<ul>');

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) { closeTo(0); continue; }
    const indent = line.match(/^[ \t]*/)[0].replace(/\t/g, '    ').length;
    const depth = Math.floor(indent / 4);
    const t = line.trim();
    let kind = null, content = t, checked = false, m;
    if ((m = t.match(RE.check))) { kind = 'check'; checked = m[1] !== ' '; content = m[2]; }
    else if ((m = t.match(RE.bullet))) { kind = 'bullet'; content = m[1]; }
    else if ((m = t.match(RE.number))) { kind = 'number'; content = m[1]; }

    if (!kind) {
      closeTo(0);
      const hm = t.match(RE.heading);
      if (hm) out.push(hm[1].length <= 1 ? `<h2>${inlineMd(hm[2])}</h2>` : `<h3>${inlineMd(hm[2])}</h3>`);
      else out.push(`<p>${inlineMd(t)}</p>`);
      continue;
    }
    items++; if (kind === 'check') checks++;
    const top = stack[stack.length - 1];
    if (top && top.depth === depth && top.kind === kind) out.push('</li>');
    else if (top && top.depth === depth) { closeTo(depth); out.push(tagFor(kind)); stack.push({ kind, depth }); }
    else if (top && top.depth > depth) {
      closeTo(depth + 1);
      const now = stack[stack.length - 1];
      if (now && now.depth === depth && now.kind === kind) out.push('</li>');
      else { closeTo(depth); out.push(tagFor(kind)); stack.push({ kind, depth }); }
    } else {
      // deeper (or first) list: nest inside the open item
      out.push(tagFor(kind)); stack.push({ kind, depth: top ? Math.max(depth, top.depth + 1) : depth });
    }
    out.push(`<li${kind === 'check' && checked ? ' data-checked=""' : ''}>${inlineMd(content)}`);
  }
  closeTo(0);
  const nonEmpty = lines.filter((l) => l.trim()).length;
  return { html: out.join('') || '<p><br></p>', type: checks && checks === nonEmpty ? 'checklist' : 'journal', items };
}

export const _test = { fromLines, superToLines };
